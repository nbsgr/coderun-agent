// ==========================================
// LEGACY VS V2 COMPACTION REPLAY BENCHMARK
// ==========================================

import * as url from 'url';
import * as cm from '../src/extension/context/session/compactionManager.js';
import * as bw from '../src/extension/context/compaction/engine/buildWireMessages.js';
import * as rmb from '../src/extension/context/compaction/budget/resolveModelBudget.js';
import * as pc from '../src/extension/providers/capabilities/providerCapsTable.js';
import * as te from '../src/extension/manager/agent/tokenEstimator.js';

// Build synthetic multi-turn 16-domain fixture without any personal paths, URLs, or credentials (U3)
function buildSanitizedSixteenDomainFixture() {
  var history = [];
  var seq = 1;
  history.push({
    role: 'user',
    kind: 'user',
    seq: seq++,
    content: 'FIRST_SPEC: Collect all 16 synthetic domains and note any blocked URL without skipping items. ' + 'requirements_detail '.repeat(55)
  });

  for (var batch = 0; batch < 16; batch++) {
    var cid = 'tc_dom_' + batch;
    history.push({
      role: 'assistant',
      kind: 'assistant',
      seq: seq++,
      reasoning_content: 'Reasoning step for domain batch ' + batch + '. ' + 'thought_trace '.repeat(60),
      content: 'Fetching domain item #' + (batch + 1),
      tool_calls: [{ id: cid, type: 'function', function: { name: 'mcp__webfetch__fetch_web_content', arguments: '{"url":"https://example.invalid/item/' + batch + '"}' } }]
    });
    history.push({
      role: 'tool',
      kind: 'tool',
      seq: seq++,
      tool_call_id: cid,
      tool_name: 'mcp__webfetch__fetch_web_content',
      content: 'SYNTHETIC_DOMAIN_' + String(batch + 1).padStart(2, '0') + ': ' + 'record_payload '.repeat(600),
      result: { outcomeStatus: 'succeeded', isError: false, isMcpTool: true, success: true }
    });
    history.push({
      role: 'assistant',
      kind: 'assistant',
      seq: seq++,
      content: 'Captured SYNTHETIC_DOMAIN_' + String(batch + 1).padStart(2, '0') + '.'
    });
    if (batch < 15) {
      history.push({ role: 'user', kind: 'user', seq: seq++, content: 'Proceed to batch ' + (batch + 2) });
    }
  }

  history.push({
    role: 'assistant',
    kind: 'assistant',
    seq: seq++,
    content: 'Attempting restricted synthetic page.',
    tool_calls: [{ id: 'tc_denied_0', type: 'function', function: { name: 'openBrowserPage', arguments: '{"url":"https://restricted.example.invalid"}' } }]
  });
  history.push({
    role: 'tool',
    kind: 'tool',
    seq: seq++,
    tool_call_id: 'tc_denied_0',
    tool_name: 'openBrowserPage',
    content: 'Permission denied by user.',
    result: { outcomeStatus: 'denied', denied: true, success: false }
  });
  return history;
}

// Build synthetic single-turn 40-exchange stress fixture
function buildSanitizedFortyExchangeFixture() {
  var history = [{ role: 'user', kind: 'user', seq: 1, content: 'Audit 40 synthetic modules sequentially under 32K local budget.' }];
  var seq = 2;
  for (var i = 0; i < 40; i++) {
    var cid = 'tc_mod_' + i;
    history.push({
      role: 'assistant',
      kind: 'assistant',
      seq: seq++,
      reasoning_content: 'Inspecting module ' + i + ' ' + 'analysis '.repeat(55),
      content: 'Inspecting synthetic module #' + i + '. ' + 'notes '.repeat(20),
      tool_calls: [{ id: cid, type: 'function', function: { name: 'read_file', arguments: '{"file_path":"src/mod_' + i + '.js"}' } }]
    });
    history.push({
      role: 'tool',
      kind: 'tool',
      seq: seq++,
      tool_call_id: cid,
      tool_name: 'read_file',
      content: 'export function mod_' + i + '() { return "' + 'z'.repeat(1800) + '"; }',
      result: { outcomeStatus: 'succeeded', success: true }
    });
  }
  return history;
}

// Verify strict 1:1 tool_call <-> tool pairing invariants on wire messages
function checkWirePairing(messages) {
  var calls = {};
  var results = {};
  var violations = 0;
  for (var i = 0; i < messages.length; i++) {
    var m = messages[i];
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (var j = 0; j < m.tool_calls.length; j++) {
        var id = m.tool_calls[j] && m.tool_calls[j].id;
        if (!id || calls[id]) violations++;
        if (id) calls[id] = true;
      }
    } else if (m.role === 'tool') {
      var rid = m.tool_call_id;
      if (!rid || results[rid]) violations++;
      if (rid) results[rid] = true;
    }
  }
  for (var k in calls) {
    if (!results[k]) violations++;
  }
  for (var rk in results) {
    if (!calls[rk]) violations++;
  }
  return violations;
}

// Compare legacy buildCompactCheckpoint vs v2 buildWireMessages on a single fixture
function compareFixture(name, history, budgetOpts) {
  var rawTokens = te.estimatePromptTokens(history);

  var tLeg0 = Date.now();
  var legacyCp = cm.buildCompactCheckpoint(history, 1, null);
  var legacyWire = [{ role: 'user', content: legacyCp.content }].concat(history.slice(Math.max(0, history.length - 4)));
  var legacyTokens = te.estimatePromptTokens(legacyWire);
  var legacyMs = Date.now() - tLeg0;
  var legacyViolations = checkWirePairing(legacyWire);

  var budget = rmb.resolveModelBudget(budgetOpts);
  var caps = pc.resolveProviderCapabilities(budgetOpts.provider || 'ollama', budgetOpts.modelName || '');
  var tV20 = Date.now();
  var v2Res = bw.buildWireMessages(history, null, budget, {
    systemPromptText: 'SYSTEM_PROMPT',
    fixedTaxTokens: 1200,
    provider: budgetOpts.provider || 'ollama',
    modelName: budgetOpts.modelName || ''
  }, null, caps);
  var v2Ms = Date.now() - tV20;
  var v2Tokens = v2Res.metrics ? v2Res.metrics.afterTokens : te.estimatePromptTokens(v2Res.wire);
  var v2Violations = checkWirePairing(v2Res.wire);
  var v2Text = JSON.stringify(v2Res.wire);
  var reductionPct = Number((((rawTokens - v2Tokens) / Math.max(1, rawTokens)) * 100).toFixed(1));

  return {
    name: name,
    rawTokens: rawTokens,
    legacyTokens: legacyTokens,
    legacyMs: legacyMs,
    legacyViolations: legacyViolations,
    v2Tokens: v2Tokens,
    v2Ms: v2Ms,
    v2Violations: v2Violations,
    v2Status: v2Res.status,
    v2ReductionPct: reductionPct,
    deniedPreserved: v2Text.indexOf('Permission denied by user') !== -1 || history.every(function noDeny(m) { return !m.result || m.result.outcomeStatus !== 'denied'; })
  };
}

// Execute comparison suite across sanitized benchmarks and print summary
export function runComparisonBenchmark() {
  var fixtures = [
    compareFixture('sixteen_domain_scrape_32k', buildSanitizedSixteenDomainFixture(), { window: 32768, provider: 'ollama', modelName: 'qwen3.5:32b' }),
    compareFixture('forty_exchange_turn_32k', buildSanitizedFortyExchangeFixture(), { window: 32768, provider: 'ollama', modelName: 'qwen3.5:32b' })
  ];
  return fixtures;
}

function runCliIfMain() {
  var isMain = false;
  try {
    isMain = Boolean(process.argv && process.argv[1] && url.pathToFileURL(process.argv[1]).href === import.meta.url);
  } catch (err) {
    console.debug('[COMPACT BENCH] Entry check fallback:', err ? err.message : err);
  }
  if (!isMain) return;
  var rows = runComparisonBenchmark();
  console.log('=== Compaction Legacy vs V2 Replay Comparison (U3 Sanitized Fixtures) ===');
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    console.log(
      '[' + r.name + '] raw=' + r.rawTokens + ' tok' +
      ' | legacy=' + r.legacyTokens + ' tok (' + r.legacyMs + 'ms, pairing_violations=' + r.legacyViolations + ')' +
      ' | v2=' + r.v2Tokens + ' tok (-' + r.v2ReductionPct + '%, ' + r.v2Ms + 'ms, status=' + r.v2Status + ', pairing_violations=' + r.v2Violations + ', denied_preserved=' + r.deniedPreserved + ')'
    );
  }
}

runCliIfMain();
