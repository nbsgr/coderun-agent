// Standalone stress test verifying serialized atomic saveTraceToDisk concurrency,
// disk-only history preservation, corrupt file backup, and zero leftover temp files.
// Strict traditional function declarations only.

import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as executionTrace from '../../src/extension/execution/executionTrace.js';

function cleanupHomeTestTraces(prefixList) {
  var homeTracesDir = path.join(os.homedir(), '.coderun', 'traces');
  if (!fs.existsSync(homeTracesDir)) {
    return;
  }
  var files = fs.readdirSync(homeTracesDir);
  for (var i = 0; i < files.length; i++) {
    for (var j = 0; j < prefixList.length; j++) {
      if (files[i].indexOf(prefixList[j]) === 0) {
        fs.rmSync(path.join(homeTracesDir, files[i]), { force: true });
        break;
      }
    }
  }
}

async function runTraceConcurrencyTests() {
  var tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'coderun-trace-save-'));
  var ts = Date.now();
  var sessionBurst = 'trace_burst_session_' + ts;
  var sessionMerge = 'trace_merge_session_' + ts;
  var sessionCorrupt = 'trace_corrupt_session_' + ts;

  try {
    // 1. Burst of concurrent un-awaited saves for the same session
    executionTrace.startRun(sessionBurst, 'run_burst_1', 'Concurrent save query 1', {}, 'qwen3', 'ollama');
    executionTrace.recordLLMCall(sessionBurst, 1, {
      model: 'qwen3',
      provider: 'ollama',
      promptMessages: [{ role: 'user', content: 'hi' }],
      responseText: 'step 1',
      durationMs: 12
    });

    var unawaitedSaves = [];
    for (var i = 0; i < 20; i++) {
      executionTrace.recordToolCall(sessionBurst, i + 1, {
        name: 'read_file',
        arguments: { path: 'file_' + i + '.js' },
        output: 'content_' + i + '_' + 'x'.repeat(250),
        durationMs: 5
      });
      unawaitedSaves.push(executionTrace.saveTraceToDisk(tempRoot, sessionBurst));
    }
    executionTrace.finishRun(sessionBurst, 'completed');
    unawaitedSaves.push(executionTrace.saveTraceToDisk(tempRoot, sessionBurst));

    var resolvedPaths = await Promise.all(unawaitedSaves);
    var burstFilePath = resolvedPaths[resolvedPaths.length - 1];
    var tracesSubdir = path.dirname(burstFilePath);

    var filesInDir = fs.readdirSync(tracesSubdir);
    var leftoverTmp = filesInDir.filter(function isTmp(name) {
      return name.indexOf('.tmp.') !== -1;
    });
    assert.strictEqual(leftoverTmp.length, 0, 'No .tmp.* files remain after concurrent burst');

    var loadedBurst = await executionTrace.loadTracesFromDisk(tempRoot, sessionBurst);
    assert.strictEqual(Array.isArray(loadedBurst), true, 'Loaded burst trace must be a valid array');
    assert.strictEqual(loadedBurst.length, 1, 'Single run ID deduplicated cleanly across burst writes');
    assert.strictEqual(loadedBurst[0].status, 'completed', 'Final finished state persisted cleanly');

    // 2. Pre-existing disk-only runs must be preserved even when saving unrelated new runs concurrently
    executionTrace.startRun(sessionMerge, 'run_disk_history_only', 'Historical disk run', {}, 'qwen3', 'ollama');
    executionTrace.finishRun(sessionMerge, 'completed');
    await executionTrace.saveTraceToDisk(tempRoot, sessionMerge);
    executionTrace.clearTraces(sessionMerge);

    executionTrace.startRun(sessionMerge, 'run_memory_new', 'Fresh in-memory run', {}, 'qwen3', 'ollama');
    executionTrace.recordLLMCall(sessionMerge, 1, {
      model: 'qwen3',
      provider: 'ollama',
      promptMessages: [{ role: 'user', content: 'new run' }],
      responseText: 'ok',
      durationMs: 10
    });
    executionTrace.finishRun(sessionMerge, 'completed');

    await Promise.all([
      executionTrace.saveTraceToDisk(tempRoot, sessionMerge),
      executionTrace.saveTraceToDisk(tempRoot, sessionMerge),
      executionTrace.saveTraceToDisk(tempRoot, sessionMerge)
    ]);

    var mergedRuns = await executionTrace.loadTracesFromDisk(tempRoot, sessionMerge);
    assert.strictEqual(mergedRuns.length, 2, 'Disk-only historical run + new in-memory run both retained');
    assert.ok(mergedRuns.some(function hasHist(r) { return r.id === 'run_disk_history_only'; }), 'Old disk run preserved');
    assert.ok(mergedRuns.some(function hasNew(r) { return r.id === 'run_memory_new'; }), 'New memory run saved');

    // 3. Corrupt file on disk must be backed up as .corrupt-<timestamp> before rewriting cleanly
    executionTrace.startRun(sessionCorrupt, 'run_seed_corrupt', 'Seed file', {}, 'qwen3', 'ollama');
    executionTrace.finishRun(sessionCorrupt, 'completed');
    var corruptFilePath = await executionTrace.saveTraceToDisk(tempRoot, sessionCorrupt);
    executionTrace.clearTraces(sessionCorrupt);

    var corruptRawPayload = '[{"id":"partial_half_written"';
    fs.writeFileSync(corruptFilePath, corruptRawPayload, 'utf-8');

    executionTrace.startRun(sessionCorrupt, 'run_after_corrupt', 'Recovery save', {}, 'qwen3', 'ollama');
    executionTrace.finishRun(sessionCorrupt, 'completed');
    await executionTrace.saveTraceToDisk(tempRoot, sessionCorrupt);

    var corruptBasename = path.basename(corruptFilePath);
    var afterFiles = fs.readdirSync(tracesSubdir);
    var corruptBackups = afterFiles.filter(function isCorruptBackup(name) {
      return name.indexOf(corruptBasename + '.corrupt-') === 0;
    });
    assert.strictEqual(corruptBackups.length, 1, 'Corrupt trace file preserved with .corrupt-<timestamp> backup');
    var backupContent = fs.readFileSync(path.join(tracesSubdir, corruptBackups[0]), 'utf-8');
    assert.strictEqual(backupContent, corruptRawPayload, 'Backup file preserves exact corrupt content for inspection');

    var recovered = await executionTrace.loadTracesFromDisk(tempRoot, sessionCorrupt);
    assert.strictEqual(JSON.parse(fs.readFileSync(corruptFilePath, 'utf8')).length, 1, 'New primary trace is valid');
    assert.strictEqual(recovered.length, 2, 'Recovery also includes the verified fallback run');
    assert.strictEqual(recovered[1].id, 'run_seed_corrupt', 'Fallback retains the original run');
    assert.strictEqual(recovered[0].id, 'run_after_corrupt', 'Recovered file holds the clean trace');

    // 4. Conditional eviction: evict excess completed runs ONLY after confirmed disk flush; never evict on write failure
    var sessionEvictOk = 'trace_evict_ok_' + ts;
    for (var ei = 1; ei <= 8; ei++) {
      executionTrace.startRun(sessionEvictOk, 'run_ev_' + ei, 'Evict query ' + ei, {}, 'qwen3', 'ollama');
      executionTrace.finishRun(sessionEvictOk, 'completed');
    }
    var okSavedPath = await executionTrace.saveTraceToDisk(tempRoot, sessionEvictOk, { disableFallbackDirs: true });
    assert.ok(okSavedPath, 'Primary disk flush succeeds for eviction test');
    var memAfterOk = executionTrace.getTraces(sessionEvictOk);
    assert.strictEqual(memAfterOk.length, 5, 'In-memory completed traces capped at 5 after confirmed flush');
    assert.strictEqual(memAfterOk[0].id, 'run_ev_4', 'Oldest completed runs evicted from RAM first');
    var allDiskAfterOk = await executionTrace.loadTracesFromDisk(tempRoot, sessionEvictOk);
    assert.strictEqual(allDiskAfterOk.length, 8, 'All 8 runs remain intact on disk and reload cleanly');
    assert.strictEqual(executionTrace.getTraces(sessionEvictOk).length, 5, 'loadTracesFromDisk keeps in-memory cache bounded to 5');

    var sessionEvictFail = 'trace_evict_fail_' + ts;
    var blockedFilePath = path.join(tempRoot, 'blocked_trace_root_file');
    fs.writeFileSync(blockedFilePath, 'not-a-directory', 'utf-8');
    for (var fi = 1; fi <= 8; fi++) {
      executionTrace.startRun(sessionEvictFail, 'run_fail_' + fi, 'Fail query ' + fi, {}, 'qwen3', 'ollama');
      executionTrace.finishRun(sessionEvictFail, 'completed');
    }
    var failSavedPath = await executionTrace.saveTraceToDisk(blockedFilePath, sessionEvictFail, { disableFallbackDirs: true });
    assert.strictEqual(failSavedPath, '', 'Failed disk flush returns empty path');
    assert.strictEqual(executionTrace.getTraces(sessionEvictFail).length, 8, 'Failed disk write must NOT evict any completed traces from RAM');

    console.log('✓ testTraceConcurrentSave passed: burst serialization, disk history retention, .corrupt backup & conditional eviction verified.');
  } finally {
    cleanupHomeTestTraces([
      'trace_' + sessionBurst,
      'trace_' + sessionMerge,
      'trace_' + sessionCorrupt,
      'trace_' + sessionEvictOk,
      'trace_' + sessionEvictFail
    ]);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

runTraceConcurrencyTests().catch(function onTestFail(err) {
  console.error('✗ testTraceConcurrentSave failed:', err);
  process.exit(1);
});
