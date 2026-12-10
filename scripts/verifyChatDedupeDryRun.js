// ==========================================
// REPEATABLE REAL-CHATS DEDUPLICATION PARITY SCRIPT
// ==========================================
// Copies stored chats into an isolated temp directory (never touches live files),
// runs v4 lossless deduplication, and asserts promptBuilder, card UI, and distinct-string parity.

import * as fs from 'fs';
import * as pa from 'path';
import * as os from 'os';
import * as as from 'assert';
import * as cd from '../src/extension/manager/chats/conversationDeduplicator.js';
import * as csm from '../src/extension/manager/chats/conversationSchemaMigrator.js';
import * as torHost from '../src/extension/tools/shared/toolOutputReader.js';
import * as torUi from '../src/UI/manager/tools/toolOutputReader.js';
import * as pb from '../src/extension/agents/prompt/promptBuilder.js';

function resolveLiveChatsDir() {
  var custom = process.argv[2] ? String(process.argv[2]).trim() : '';
  if (custom) return pa.resolve(custom);
  var appData = process.env.APPDATA || '';
  if (!appData) return '';
  return pa.join(appData, 'Code', 'User', 'globalStorage', 'bala-siva-ganesh.ai-agent', 'chats');
}

function collectDistinctToolStrings(msg) {
  var set = new Set();
  if (!msg || typeof msg !== 'object') return set;
  var r = (msg.result && typeof msg.result === 'object') ? msg.result : null;
  if (r) {
    if (typeof r.content === 'string' && r.content) set.add(r.content);
    if (typeof r.output === 'string' && r.output) set.add(r.output);
    if (typeof r.message === 'string' && r.message) set.add(r.message);
    if (typeof r.result === 'string' && r.result) set.add(r.result);
    if (typeof r.summary === 'string' && r.summary) set.add(r.summary);
  }
  return set;
}

function stripExpectedMessageDupForCompare(contentStr, msgObj) {
  if (typeof contentStr !== 'string') return contentStr;
  var r = (msgObj && msgObj.result && typeof msgObj.result === 'object') ? msgObj.result : null;
  var anchor = r && (typeof r.content === 'string' ? r.content : (typeof r.output === 'string' ? r.output : null));
  if (!anchor || !contentStr.startsWith('Tool: ')) return contentStr;
  var marker = 'Content:' + anchor;
  var idx = contentStr.indexOf(marker);
  if (idx === -1) return contentStr;
  var dup = '\nMessage: ' + anchor;
  var mIdx = contentStr.indexOf(dup, idx + marker.length);
  if (mIdx === -1) return contentStr;
  var end = mIdx + dup.length;
  if (end === contentStr.length || contentStr.charAt(end) === '\n') {
    return contentStr.slice(0, mIdx) + contentStr.slice(end);
  }
  return contentStr;
}

async function runDryRunVerification() {
  var srcDir = resolveLiveChatsDir();
  if (!srcDir || !fs.existsSync(srcDir)) {
    console.log('[DRY RUN] Chats directory not found, skipping:', srcDir);
    return;
  }

  var tmpCopyDir = fs.mkdtempSync(pa.join(os.tmpdir(), 'coderun-dedupe-dryrun-'));
  var origTotalBytes = 0;
  var newTotalBytes = 0;
  var verifiedFiles = 0;
  var verifiedToolMsgs = 0;
  var diffPreservedCount = 0;

  try {
    var entries = fs.readdirSync(srcDir);
    for (var i = 0; i < entries.length; i++) {
      var name = entries[i];
      if (!name.endsWith('.json') || name.endsWith('.meta.json') || name.includes('.tmp.')) {
        continue;
      }
      var srcPath = pa.join(srcDir, name);
      var copyPath = pa.join(tmpCopyDir, name);
      fs.copyFileSync(srcPath, copyPath);

      var rawBefore = fs.readFileSync(copyPath, 'utf8');
      origTotalBytes += Buffer.byteLength(rawBefore, 'utf8');

      var convBefore = JSON.parse(rawBefore);
      var convAfter = cd.deduplicateConversationRecord(convBefore, csm.CURRENT_CHAT_SCHEMA_VERSION);
      var rawAfter = JSON.stringify(convAfter);
      newTotalBytes += Buffer.byteLength(rawAfter, 'utf8');

      var beforeMsgs = Array.isArray(convBefore.messages) ? convBefore.messages : [];
      var afterMsgs = Array.isArray(convAfter.messages) ? convAfter.messages : [];
      as.strictEqual(afterMsgs.length, beforeMsgs.length, name + ': message count changed');

      for (var mi = 0; mi < beforeMsgs.length; mi++) {
        var bm = beforeMsgs[mi];
        var am = afterMsgs[mi];
        as.strictEqual(am.role, bm.role, name + ' #' + mi + ': role mismatch');

        if (bm.role !== 'tool') {
          as.deepStrictEqual(am, bm, name + ' #' + mi + ': non-tool message mutated');
          continue;
        }

        verifiedToolMsgs++;
        var beforeStrings = collectDistinctToolStrings(bm);
        var afterStrings = collectDistinctToolStrings(am);
        beforeStrings.forEach(function checkKept(val) {
          as.ok(afterStrings.has(val), name + ' #' + mi + ': lost distinct string value');
        });

        if (bm.result && typeof bm.result.message === 'string' && typeof bm.result.content === 'string' && bm.result.message !== bm.result.content) {
          as.strictEqual(am.result.message, bm.result.message, name + ' #' + mi + ': lost non-equal result.message');
          diffPreservedCount++;
        }

        var strippedOrigToolContent = stripExpectedMessageDupForCompare(bm.content, bm);
        as.strictEqual(am.content, strippedOrigToolContent, name + ' #' + mi + ': outer content differed beyond expected duplicate \\nMessage: strip');

        // Verify Host and UI readers extract identical text before vs after deduplication
        var hostBefore = torHost.getCanonicalToolOutputText(bm);
        var hostAfter = torHost.getCanonicalToolOutputText(am);
        as.strictEqual(hostAfter, hostBefore, name + ' #' + mi + ': host reader text mismatch');

        var uiBefore = torUi.getToolOutputText(bm.result, bm.content);
        var uiAfter = torUi.getToolOutputText(am.result, am.content);
        as.strictEqual(uiAfter, uiBefore, name + ' #' + mi + ': UI reader text mismatch');
      }

      // Verify exact promptBuilder parity (system + user + assistant identical; tool outputs equal modulo removed duplicate \nMessage:)
      var builtBefore = await pb.buildMessages('', { history: beforeMsgs, legacyTestMode: true });
      var builtAfter = await pb.buildMessages('', { history: afterMsgs, legacyTestMode: true });
      as.strictEqual(builtAfter.length, builtBefore.length, name + ': promptBuilder length mismatch');
      for (var bi = 1; bi < builtBefore.length; bi++) {
        var bRole = builtBefore[bi].role;
        as.strictEqual(builtAfter[bi].role, bRole, name + ' prompt #' + bi + ': role mismatch');
        if (bRole === 'user' || bRole === 'assistant') {
          as.strictEqual(builtAfter[bi].content, builtBefore[bi].content, name + ' prompt #' + bi + ': non-tool content mismatch');
          as.strictEqual(builtAfter[bi].thinking, builtBefore[bi].thinking, name + ' prompt #' + bi + ': thinking mismatch');
          as.deepStrictEqual(builtAfter[bi].tool_calls, builtBefore[bi].tool_calls, name + ' prompt #' + bi + ': tool_calls mismatch');
        } else if (bRole === 'tool' && builtBefore[bi].content !== builtAfter[bi].content) {
          var origToolMatch = beforeMsgs.find(function matchTool(tm) { return tm && tm.seq === builtBefore[bi].seq; }) || beforeMsgs[bi - 1];
          var normalizedOrigTool = stripExpectedMessageDupForCompare(builtBefore[bi].content, origToolMatch);
          as.strictEqual(builtAfter[bi].content, normalizedOrigTool, name + ' prompt #' + bi + ': unexpected promptBuilder tool diff');
        }
      }

      verifiedFiles++;
    }

    var savedBytes = origTotalBytes - newTotalBytes;
    var pct = origTotalBytes > 0 ? ((savedBytes / origTotalBytes) * 100).toFixed(1) : '0.0';
    console.log(JSON.stringify({
      ok: true,
      verifiedFiles: verifiedFiles,
      verifiedToolMsgs: verifiedToolMsgs,
      diffPreservedCount: diffPreservedCount,
      origMB: +(origTotalBytes / 1048576).toFixed(2),
      afterMB: +(newTotalBytes / 1048576).toFixed(2),
      savedMB: +(savedBytes / 1048576).toFixed(2),
      pctSaved: +pct
    }, null, 2));
  } finally {
    fs.rmSync(tmpCopyDir, { recursive: true, force: true });
  }
}

runDryRunVerification().catch(function onDryRunErr(err) {
  console.error('[DRY RUN] Parity check failed:', err);
  process.exitCode = 1;
});
