// ==========================================
// PR B3/B4: V2 COMPACTION ENGINE & ACCEPTANCE TESTS
// ==========================================

import * as assert from 'assert';
import * as bw from '../../src/extension/context/compaction/engine/buildWireMessages.js';
import * as gh from '../../src/extension/context/compaction/engine/compactionGroupHelpers.js';
import * as cc from '../../src/extension/context/compaction/config/compactionConstants.js';
import * as rmb from '../../src/extension/context/compaction/budget/resolveModelBudget.js';
import * as pct from '../../src/extension/providers/capabilities/providerCapsTable.js';
import * as pb from '../../src/extension/agents/prompt/promptBuilder.js';
import * as cbg from '../../src/extension/manager/agent/contextBudgetGuard.js';
import * as cmpService from '../../src/extension/manager/chats/chatCompactionService.js';
import * as csSvc from '../../src/extension/manager/chats/conversationsService.js';
import * as ccs from '../../src/extension/repository/chats/compactionCheckpointStore.js';
import * as csa from '../../src/extension/repository/chats/conversationStorageAdapter.js';
import * as lel from '../../src/extension/manager/agent/liveExecutionLedger.js';
import * as uh from '../../src/extension/manager/agent/uiHistoryMirrorService.js';
import * as hs from '../../src/extension/manager/agent/historySync.js';
import * as s2 from '../../src/extension/context/compaction/engine/compactStageTools.js';
import * as bcp from '../../src/extension/context/workspace/browserContextProvider.js';
import * as bState from '../../src/extension/manager/browser/browserState.js';
import * as vbDefs from '../../src/extension/tools/vscodeBrowserToolsDefinitions.js';
import * as tc from '../../src/extension/tools/registry/toolCatalog.js';
import * as cmpBench from '../../scripts/compareCompactionEngines.js';
import { recallToolResultTool } from '../../src/extension/tools/history/recallToolResult.js';
import * as ce from '../../src/extension/agents/prompt/contextEngine.js';
import * as mm from '../../src/extension/context/session/memoryManager.js';
import * as gt from '../../src/extension/context/session/goalTracker.js';
import * as te from '../../src/extension/manager/agent/tokenEstimator.js';
import * as st from '../../src/extension/manager/agent/streamTurn.js';
import * as aef from '../../src/extension/manager/agent/apiErrorFormatter.js';
import * as tmState from '../../src/extension/agents/state/tokenManager.js';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fsp from 'node:fs/promises';

// Assert every assistant tool_call in wire has an exact matching tool response and vice versa
function assertStrictOneToOnePairing(wire, label) {
  var callIds = {};
  var resultIds = {};
  var callCount = 0;
  var resultCount = 0;
  for (var i = 0; i < wire.length; i++) {
    var m = wire[i];
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (var c = 0; c < m.tool_calls.length; c++) {
        var cid = m.tool_calls[c] && m.tool_calls[c].id;
        assert.ok(cid, label + ': missing wire tool_call id');
        callIds[cid] = (callIds[cid] || 0) + 1;
        callCount++;
      }
    } else if (m.role === 'tool') {
      assert.ok(m.tool_call_id, label + ': missing wire tool_call_id');
      resultIds[m.tool_call_id] = (resultIds[m.tool_call_id] || 0) + 1;
      resultCount++;
    }
  }
  assert.strictEqual(callCount, resultCount, label + ': call count must match tool result count');
  for (var k in callIds) {
    assert.strictEqual(callIds[k], 1, label + ': duplicate callId ' + k);
    assert.strictEqual(resultIds[k], 1, label + ': missing/duplicate result for ' + k);
  }
}

// Generate synthetic single-turn history with N heavy tool exchanges (zero real personal data, U3)
function buildSyntheticTurnWithExchanges(numExchanges, payloadSizeChars, includeThinking) {
  var history = [{ role: 'user', kind: 'user', seq: 1, content: 'Inspect synthetic benchmark project files thoroughly.' }];
  var seq = 2;
  for (var i = 0; i < numExchanges; i++) {
    var cid = 'tc_syn_' + i;
    var asst = {
      role: 'assistant',
      kind: 'assistant',
      seq: seq++,
      content: 'Reading synthetic module #' + i + '. ' + 'Narration commentary '.repeat(25),
      tool_calls: [{ id: cid, type: 'function', function: { name: 'read_file', arguments: '{"file_path":"src/mod_' + i + '.js"}' } }]
    };
    if (includeThinking) {
      asst.reasoning_content = 'Deep reasoning scratchpad step ' + i + ' ' + 'thought '.repeat(80);
      asst.thoughtSignature = 'sig_' + i;
    }
    history.push(asst);
    history.push({
      role: 'tool',
      kind: 'tool',
      seq: seq++,
      tool_call_id: cid,
      tool_name: 'read_file',
      content: 'function mod_' + i + '() { return "' + 'x'.repeat(payloadSizeChars) + '"; }',
      result: { outcomeStatus: 'succeeded', success: true }
    });
  }
  return history;
}

// Generate sanitized multi-turn 16-domain scrape simulation (U3, U4)
function buildSanitizedSixteenListFixture() {
  var history = [];
  var seq = 1;
  // Turn 1: initial detailed prompt (> 400 chars, tested against FIRST_PROMPT_CAP = 2000)
  history.push({
    role: 'user',
    kind: 'user',
    seq: seq++,
    content: 'FIRST_SPEC: Collect all 16 synthetic domain items carefully without skipping any item IDs. ' + 'spec_detail '.repeat(60)
  });

  for (var batch = 0; batch < 16; batch++) {
    var cid = 'tc_scrape_' + batch;
    history.push({
      role: 'assistant',
      kind: 'assistant',
      seq: seq++,
      reasoning_content: 'Reasoning batch ' + batch + ' ' + 'scratch '.repeat(50),
      content: 'Fetching synthetic domain list #' + (batch + 1),
      tool_calls: [{ id: cid, type: 'function', function: { name: 'mcp__webfetch__fetch_web_content', arguments: '{"url":"https://example.invalid/domain/' + batch + '"}' } }]
    });
    history.push({
      role: 'tool',
      kind: 'tool',
      seq: seq++,
      tool_call_id: cid,
      tool_name: 'mcp__webfetch__fetch_web_content',
      content: 'DOMAIN_ITEM_' + String(batch + 1).padStart(2, '0') + ': payload ' + 'data '.repeat(900),
      result: { outcomeStatus: 'succeeded', isError: false, isMcpTool: true, success: true }
    });
    history.push({
      role: 'assistant',
      kind: 'assistant',
      seq: seq++,
      content: 'Recorded DOMAIN_ITEM_' + String(batch + 1).padStart(2, '0') + '.'
    });
    // Start next turn cleanly to test multi-turn Stage 4 folding + denied permission survival
    if (batch < 15) {
      history.push({ role: 'user', kind: 'user', seq: seq++, content: 'Continue domain batch ' + (batch + 2) });
    }
  }

  // Inject denied navigation in the active tail/recent group (must NEVER turn into ✅)
  history.push({
    role: 'assistant',
    kind: 'assistant',
    seq: seq++,
    content: 'Attempting restricted navigation',
    tool_calls: [{ id: 'tc_denied_nav', type: 'function', function: { name: 'openBrowserPage', arguments: '{"url":"https://restricted.example.invalid"}' } }]
  });
  history.push({
    role: 'tool',
    kind: 'tool',
    seq: seq++,
    tool_call_id: 'tc_denied_nav',
    tool_name: 'openBrowserPage',
    content: 'Permission denied by user.',
    result: { outcomeStatus: 'denied', denied: true, success: false }
  });
  return history;
}

// Verify idempotency, lazy null record below trigger, frontier invariants, rewind, and >= 2x reset
async function verifyCoreProjectionAndHygieneInvariants() {
  var smallHist = buildSyntheticTurnWithExchanges(2, 120, false);
  var bigBudget = rmb.resolveModelBudget({ window: 131072, modelName: 'gpt-4o' });
  var capsOpenAi = { requiresActiveChainReasoning: false, usageIncludesCachedTokens: true, toolCallIdPattern: 'alnum40', requiresAlternation: false };

  var under1 = bw.buildWireMessages(smallHist, null, bigBudget, { systemPromptText: 'SYS', fixedTaxTokens: 200 }, null, capsOpenAi);
  assert.strictEqual(under1.status, 'below_trigger');
  assert.strictEqual(under1.nextRecord, null, 'Under trigger keeps lazy null CompactionRecord (T4)');
  assertStrictOneToOnePairing(under1.wire, 'below_trigger');
  var under2 = bw.buildWireMessages(smallHist, null, bigBudget, { systemPromptText: 'SYS', fixedTaxTokens: 200 }, null, capsOpenAi);
  assert.strictEqual(JSON.stringify(under1.wire), JSON.stringify(under2.wire), 'Below-trigger projection is byte-identical');

  // Assert zero internal fields leak to wire (seq, kind, outcomeStatus, result)
  for (var wi = 0; wi < under1.wire.length; wi++) {
    assert.strictEqual(under1.wire[wi].seq, undefined, 'seq stripped on wire');
    assert.strictEqual(under1.wire[wi].kind, undefined, 'kind stripped on wire');
    assert.strictEqual(under1.wire[wi].outcomeStatus, undefined, 'outcomeStatus stripped on wire');
  }

  // 40-exchange single turn on tight 32K local model (A1, R1, T6)
  var fortyEx = buildSyntheticTurnWithExchanges(40, 900, true);
  var local32k = rmb.resolveModelBudget({ window: 32768, modelName: 'deepseek-r1' });
  var capsStrict = { requiresActiveChainReasoning: true, usageIncludesCachedTokens: false, toolCallIdPattern: 'strict9', requiresAlternation: true };
  var res32 = bw.buildWireMessages(fortyEx, null, local32k, { systemPromptText: 'SYS_PROMPT', fixedTaxTokens: 1500 }, null, capsStrict);
  assert.ok(res32.metrics.afterTokens <= local32k.targetTokens, '40-exchange single turn reaches <= targetTokens on 32K (' + res32.metrics.afterTokens + ' <= ' + local32k.targetTokens + ')');
  assert.ok(res32.nextRecord && res32.nextRecord.stepFoldUpToSeq > 0, 'Active-group step fold engaged cleanly');
  assert.strictEqual(res32.wire[1].content, fortyEx[0].content);
  assert.strictEqual(res32.wire[2].role, 'assistant');
  assert.match(res32.wire[2].content, /Earlier steps in this task/);
  assertStrictOneToOnePairing(res32.wire, 'forty_exchange_32k');
  // Verify strict9 ID pattern enforced on wire (T3)
  var firstWireAsst = res32.wire.find(function isAsstTc(m) { return m.role === 'assistant' && m.tool_calls; });
  assert.ok(firstWireAsst && /^[A-Za-z0-9]{9}$/.test(firstWireAsst.tool_calls[0].id), 'Wire enforces strict9 9-char alphanumeric tool_call_id');
  // Verify DeepSeek active-chain reasoning preserved cleanly
  assert.ok(firstWireAsst.reasoning_content, 'Active-chain reasoning_content preserved when requiresActiveChainReasoning=true');

  // Idempotency when running buildWireMessages twice with identical inputs + nextRecord
  var idem2 = bw.buildWireMessages(fortyEx, res32.nextRecord, local32k, { systemPromptText: 'SYS_PROMPT', fixedTaxTokens: 1500 }, null, capsStrict);
  assert.strictEqual(JSON.stringify(res32.wire), JSON.stringify(idem2.wire), 'Compacted projection is idempotent');

  // Rewind/delete safety test (T9): chop off last 20 messages and ensure frontiers clamp cleanly without breaking pairing
  var rewoundHist = fortyEx.slice(0, fortyEx.length - 20);
  var rewoundRes = bw.buildWireMessages(rewoundHist, res32.nextRecord, local32k, { systemPromptText: 'SYS_PROMPT', fixedTaxTokens: 1500 }, null, capsStrict);
  assert.ok(rewoundRes.nextRecord.frontiers.reasoningSeq <= rewoundHist[rewoundHist.length - 1].seq, 'Rewind clamps frontiers to remaining maxSeq (T9)');
  assertStrictOneToOnePairing(rewoundRes.wire, 'rewound_chat');

  // >= 2x budget growth resets frontiers cleanly back to full history (S9)
  var upgraded128k = rmb.resolveModelBudget({ window: 131072, modelName: 'gpt-4o' });
  var resetRes = bw.buildWireMessages(fortyEx, res32.nextRecord, upgraded128k, { systemPromptText: 'SYS_PROMPT', fixedTaxTokens: 1500 }, null, capsOpenAi);
  assert.strictEqual(resetRes.metrics.grewReset, true, '>= 2x budget growth triggers frontier reset (S9)');
  assert.strictEqual(resetRes.nextRecord, null, 'Full history fits under trigger after 2x reset');

  // Completed group with prior stepFoldUpToSeq keeps stepFold applied until Stage 4 folds it, then includes Prior steps in ledger (R11)
  var multiTurnSmall = fortyEx.concat([
    { role: 'user', kind: 'user', seq: 200, content: 'Second short prompt' },
    { role: 'assistant', kind: 'assistant', seq: 201, content: 'Completed second user task.' }
  ]);
  var keptStepFold = bw.buildWireMessages(multiTurnSmall, res32.nextRecord, local32k, { systemPromptText: 'SYS', fixedTaxTokens: 1200 }, null, capsOpenAi);
  assert.ok(keptStepFold.wire[2].role === 'assistant' && keptStepFold.wire[2].content.indexOf('[Earlier steps in this task') !== -1, 'Completed group keeps stepFold applied while unfolded by Stage 4 (R11)');

  var multiTurnLarge = fortyEx.concat([
    { role: 'user', kind: 'user', seq: 200, content: 'Second heavy prompt ' + 'detail_token_'.repeat(3000) },
    { role: 'assistant', kind: 'assistant', seq: 201, content: 'Completed second user task.' }
  ]);
  var foldedPrevStep = bw.buildWireMessages(multiTurnLarge, res32.nextRecord, local32k, { systemPromptText: 'SYS', fixedTaxTokens: 1200 }, null, capsOpenAi);
  assert.ok(foldedPrevStep.wire[1].content.indexOf('Prior steps:') !== -1, 'Stage 4 ledger includes Prior steps when folding previously step-folded group (R11)');
}

// Verify sanitized 16-domain acceptance fixture: >= 40% reduction (U4), ledger <= 6% cap, FIRST_PROMPT_CAP, requiresAlternation merge (T8), and denied preservation
async function verifySixteenListAcceptanceAndPromptBuilder() {
  var hist16 = buildSanitizedSixteenListFixture();
  var local32k = rmb.resolveModelBudget({ window: 32768, modelName: 'mistral-small' });
  var capsMistral = { requiresActiveChainReasoning: true, usageIncludesCachedTokens: false, toolCallIdPattern: 'strict9', requiresAlternation: true };

  var res = bw.buildWireMessages(hist16, null, local32k, { systemPromptText: 'SYS', fixedTaxTokens: 1500 }, null, capsMistral);
  var reductionPct = (res.metrics.beforeTokens - res.metrics.afterTokens) / Math.max(1, res.metrics.beforeTokens);
  assert.ok(reductionPct >= 0.40, '16-domain fixture achieves >= 40% token reduction (' + Math.round(reductionPct * 100) + '%, U4)');
  assertStrictOneToOnePairing(res.wire, 'sixteen_list_acceptance');

  // Verify no consecutive role:'user' messages when requiresAlternation=true (T8)
  for (var wi = 1; wi < res.wire.length; wi++) {
    assert.ok(!(res.wire[wi].role === 'user' && res.wire[wi - 1].role === 'user'), 'No consecutive user messages with requiresAlternation=true (T8)');
  }
  // Verify Turn 1 FIRST_PROMPT_CAP text preserved inside Stage 4 ledger & denied navigation preserved (never ✅)
  assert.strictEqual(res.wire[1].role, 'assistant');
  var ledgerContent = res.wire[1].content;
  assert.ok(ledgerContent.indexOf('FIRST_SPEC:') !== -1 && ledgerContent.length <= Math.floor(cc.COMPACTION_CONSTANTS.LEDGER_MAX_PCT * local32k.effectiveInputLimit * 2.6) + 2500, 'Turn 1 first prompt retained cleanly within bounded ledger');
  var serializedWire = JSON.stringify(res.wire);
  assert.ok(serializedWire.indexOf('denied') !== -1 && serializedWire.indexOf('✅ Permission denied') === -1, 'Denied navigation preserved cleanly without ✅');

  // Verify promptBuilder ALWAYS checks external v2CompactionRecord without needing any engine flag
  var snapshotBefore = JSON.stringify(hist16);
  var capturedProj = null;
  var builtWire = await pb.buildMessages('Final question', {
    history: hist16,
    v2CompactionRecord: res.nextRecord,
    provider: 'mistral',
    model: 'mistral-small',
    v2Budget: local32k,
    providerCaps: capsMistral,
    onV2Projection: function capFn(p) { capturedProj = p; }
  });
  assert.strictEqual(JSON.stringify(hist16), snapshotBefore, 'promptBuilder never mutates stored history');
  assert.ok(Array.isArray(builtWire) && capturedProj && capturedProj.nextRecord, 'promptBuilder projects via external CompactionRecord by default without flag');
}

// Verify raw running-total drift <= 2% (T7), 1000-message < 100ms benchmark (S8), recall_tool_result (A6, S6), unreachable warn-once, and overflow retry
async function verifyPerformanceRecallAndGuards() {
  // T7: Raw running total delta within 2% of fresh full re-estimate
  var randHist = buildSyntheticTurnWithExchanges(18, 650, true);
  var b32 = rmb.resolveModelBudget({ window: 32768, modelName: 'gpt-4o' });
  var proj = bw.buildWireMessages(randHist, null, b32, { systemPromptText: 'SYS', fixedTaxTokens: 1000 }, null, { requiresAlternation: false });
  var directReEst = 1000;
  for (var ri = 1; ri < proj.wire.length; ri++) {
    directReEst += gh.estimateMessageRawTokens(proj.wire[ri]);
  }
  var drift = Math.abs(proj.metrics.afterTokens - directReEst) / Math.max(1, directReEst);
  assert.ok(drift <= 0.02, 'Incremental running token estimate within <= 2% of full wire re-estimate (drift=' + (drift * 100).toFixed(2) + '%, T7)');

  // S8: Projecting a 1000-message history finishes well under 100ms
  var big1000 = buildSyntheticTurnWithExchanges(499, 120, false); // 1 + 998 = 999 msgs + 1 = 1000
  big1000.push({ role: 'user', kind: 'user', seq: 2000, content: 'Final summary ask' });
  assert.ok(big1000.length >= 1000);
  var t0 = Date.now();
  var speedRes = bw.buildWireMessages(big1000, null, b32, { systemPromptText: 'SYS', fixedTaxTokens: 1000 }, null, { requiresAlternation: false });
  var elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 100, '1000-message projection took ' + elapsedMs + 'ms (must be < 100ms, S8)');
  assertStrictOneToOnePairing(speedRes.wire, '1000_message_bench');

  // Target unreachable warns once per signature (R11)
  var tinyBudget = rmb.resolveModelBudget({ window: 8192, modelName: 'qwen3.5:0.8b' });
  var unreach1 = bw.buildWireMessages(buildSyntheticTurnWithExchanges(3, 50, false), null, tinyBudget, { systemPromptText: 'SYS', fixedTaxTokens: tinyBudget.targetTokens + 500 }, null, {});
  assert.strictEqual(unreach1.status, 'target_unreachable');
  var unreach2 = bw.buildWireMessages(buildSyntheticTurnWithExchanges(3, 50, false), unreach1.nextRecord, tinyBudget, { systemPromptText: 'SYS', fixedTaxTokens: tinyBudget.targetTokens + 500 }, null, {});
  assert.strictEqual(unreach2.status, 'target_unreachable_cached', 'Unreachable budget skips repeated thrashing cleanly');

  // S6 + A6: recall_tool_result prefers seq, returns latest match + ambiguity notice for duplicate tool_call_id, and stub points to original seq
  var storedForRecall = [
    { role: 'tool', seq: 11, tool_call_id: 'dup_call', tool_name: 'mcp__fetch__get', content: 'OLD_VERSION_CONTENT_11' },
    { role: 'tool', seq: 29, tool_call_id: 'dup_call', tool_name: 'mcp__fetch__get', content: 'NEW_VERSION_CONTENT_29' }
  ];
  var recGen = recallToolResultTool({ tool_call_id: 'dup_call', startChar: 0, endChar: 500 }, {
    getHistoryMessages: function getHistFn() { return storedForRecall; }
  });
  var recYield = (await recGen.next()).value;
  assert.ok(recYield && recYield.content.indexOf('NEW_VERSION_CONTENT_29') !== -1, 'Ambiguous id returns latest match (S6)');
  assert.ok(recYield.content.indexOf('2 entries shared tool_call_id') !== -1, 'Ambiguous lookup emits notice recommending seq (S6)');

  // A6 non-chaining stub check when a recall_tool_result turn itself gets compacted in Stage 2
  var recallTurnHist = [
    { role: 'user', kind: 'user', seq: 1, content: 'Start' },
    { role: 'assistant', kind: 'assistant', seq: 2, tool_calls: [{ id: 'tc_r', type: 'function', function: { name: 'recall_tool_result', arguments: '{"seq":11}' } }] },
    { role: 'tool', kind: 'tool', seq: 3, tool_call_id: 'tc_r', tool_name: 'recall_tool_result', content: '[Recalled...] ' + 'x'.repeat(3000), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'user', kind: 'user', seq: 4, content: 'Next task ' + 'y'.repeat(1200) }
  ];
  var recCompacted = bw.buildWireMessages(recallTurnHist, null, rmb.resolveModelBudget({ window: 8192, workingCeiling: 1200 }), { systemPromptText: 'SYS', fixedTaxTokens: 400 }, null, {});
  var wireRecallTool = recCompacted.wire.find(function isRecTool(m) { return m.role === 'tool'; });
  if (wireRecallTool) {
    assert.ok(wireRecallTool.content.indexOf('seq=11') !== -1, 'Compacted recall_tool_result stub points back to ORIGINAL seq=11 (A6)');
  }

  // Single overflow recovery & active-loop >=92% emergency vs idle >=80% post-turn boundary checks
  var ovMsgs = [{ role: 'system', content: 'SYS' }].concat(buildSyntheticTurnWithExchanges(8, 800, false));
  var ovRes = cbg.tryCompactOnOverflow(ovMsgs, [], 32768, 'maximum context length is 4096 tokens', { immutableUiMessages: ovMsgs.slice(1) }, 'sess_ov');
  assert.strictEqual(ovRes.compacted, true, 'Overflow recovery lowers learned cap and compacts cleanly once');

  // Active running loop should NOT trigger at 82% (< 92% emergency), whereas post-turn idle trigger DOES fire at >= 80%
  var midHist = buildSyntheticTurnWithExchanges(10, 6200, false);
  var midWindow32 = { model: 'gpt-4o', provider: 'openai', contextLength: 32768 };
  var midLoopCtx = {
    immutableUiMessages: midHist.slice(),
    config: midWindow32,
    systemPromptMessage: { role: 'system', content: 'SYS' }
  };
  var midLoopProj = cbg.projectV2WireInLoop([{ role: 'system', content: 'SYS' }].concat(midHist), [], 27852, midLoopCtx, 'sess_mid_loop');
  assert.strictEqual(midLoopProj.compacted, false, 'Active running loop skips normal 80% compaction (preserves KV prefix below 92% emergency threshold)');

  var postTurnEvents = [];
  midLoopCtx.lastRequestContextTokens = 23000; // >= 80% of ~27,852 effectiveInputLimit
  var postTurnRes = cbg.maybeCompactAfterTurnComplete(
    [{ role: 'system', content: 'SYS' }].concat(midHist),
    [],
    midLoopCtx,
    'sess_post_turn',
    function capturePostEv(e) { postTurnEvents.push(e); }
  );
  assert.strictEqual(postTurnRes.compacted, true, 'Idle post-turn boundary compacts cleanly when single-call tokens >= 80%');
  assert.ok(postTurnEvents.some(function isPostCp(e) { return e.type === 'compactCheckpoint' && e.auto === true; }), 'Idle post-turn compaction emits compactCheckpoint banner');

  // Regression guard: multi-iteration projectV2WireInLoop + syncImmutableUiHistory with strict9 caps never duplicates or corrupts IDs
  var strictCtx = {
    config: { provider: 'compatible:inception', model: 'mercury-3' },
    systemPromptMessage: { role: 'system', content: 'SYS' },
    immutableUiMessages: [
      { role: 'user', kind: 'user', seq: 1, content: 'Demo' },
      { role: 'assistant', kind: 'assistant', seq: 2, content: '', tool_calls: [{ id: 'call_m1', type: 'function', function: { name: 'create_plan', arguments: '{}' } }] },
      { role: 'tool', kind: 'tool', seq: 3, tool_call_id: 'call_m1', tool_name: 'create_plan', content: 'ok' }
    ]
  };
  var strictWire = [{ role: 'system', content: 'SYS' }].concat(strictCtx.immutableUiMessages.map(function cpM(m) { return Object.assign({}, m); }));
  for (var itM = 2; itM <= 5; itM++) {
    cbg.projectV2WireInLoop(strictWire, [], 100000, strictCtx, 'sess_strict_loop');
    uh.syncImmutableUiHistory(strictCtx, strictWire.slice(1));
    strictWire.push({ role: 'assistant', content: '', tool_calls: [{ id: 'call_it_' + itM, type: 'function', function: { name: 'get_file_info', arguments: '{}' } }] });
    strictWire.push({ role: 'tool', tool_call_id: 'call_it_' + itM, tool_name: 'get_file_info', content: 'ok' });
    uh.syncImmutableUiHistory(strictCtx, strictWire.slice(1));
  }
  assert.strictEqual(strictCtx.immutableUiMessages.length, 11, 'Multi-iteration loop mirror never duplicates entries under strict9 caps');
  assert.strictEqual(strictCtx.immutableUiMessages[1].tool_calls[0].id, 'call_m1', 'Original tool_call_id preserved intact in mirror');

  // Regression guard: applyStage2Tools splicing multiple interrupted synthetic results never corrupts later pair indices
  var brokenMultiGroup = [{
    groupIndex: 0,
    startSeq: 1,
    endSeq: 3,
    isActiveGroup: true,
    userMsg: { role: 'user', kind: 'user', seq: 1, content: 'Run tools' },
    messages: [
      { role: 'user', kind: 'user', seq: 1, content: 'Run tools' },
      { role: 'assistant', kind: 'assistant', seq: 2, content: '', tool_calls: [{ id: 'orph_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
      { role: 'assistant', kind: 'assistant', seq: 3, content: '', tool_calls: [{ id: 'orph_2', type: 'function', function: { name: 'list_directory', arguments: '{}' } }] }
    ]
  }];
  s2.applyStage2Tools(brokenMultiGroup, 0, 10, 4000, null);
  assert.strictEqual(brokenMultiGroup[0].messages.length, 5, 'Both orphan calls receive adjacent synthetic cancelled results without index shift error');
  assert.strictEqual(brokenMultiGroup[0].messages[2].tool_call_id, 'orph_1');
  assert.strictEqual(brokenMultiGroup[0].messages[4].tool_call_id, 'orph_2');
}

async function verifyEndToEndWiringAndFollowUps() {
  // 1. Verify manual compaction ALWAYS stores checkpoint externally without overwriting full history (zero engineOverride needed)
  var gStore = {};
  var mockExtCtx = {
    globalState: {
      get: function getGs(k, defVal) { return Object.prototype.hasOwnProperty.call(gStore, k) ? gStore[k] : defVal; },
      update: async function updGs(k, v) { gStore[k] = v; }
    }
  };
  var fullHistory = buildSyntheticTurnWithExchanges(18, 900, true);
  await csa.saveStoredConversationsUnified(mockExtCtx, JSON.stringify([{ id: 'conv_v2_manual', messages: fullHistory, updatedAt: Date.now() }]), { dirtyIds: { conv_v2_manual: true } });

  var postedMsgs = [];
  var fakeWebview = { postMessage: function postMsg(p) { postedMsgs.push(p); return Promise.resolve(true); } };
  await cmpService.compactConversation({
    conversationId: 'conv_v2_manual',
    model: 'qwen3.5:32b',
    provider: 'ollama',
    contextWindow: 32768,
    messages: fullHistory
  }, fakeWebview, mockExtCtx);

  assert.strictEqual(postedMsgs[0].type, 'compactionProgress');
  assert.strictEqual(postedMsgs[0].active, true);
  assert.strictEqual(postedMsgs.at(-1).active, false);
  var cpBannerMsg = postedMsgs.find(function findCpMsg(m) { return m.type === 'compactCheckpoint'; });
  assert.ok(cpBannerMsg && cpBannerMsg.checkpoint && cpBannerMsg.checkpoint.isV2 === true, 'Manual v2 compaction emits isV2 compactCheckpoint banner');
  assert.strictEqual(cpBannerMsg.context.input, cpBannerMsg.checkpoint.metrics.afterTokens);
  assert.strictEqual(cpBannerMsg.context.approximate, true);
  var savedCpRec = ccs.loadCompactionCheckpoint(mockExtCtx, 'conv_v2_manual');
  assert.ok(savedCpRec && savedCpRec.frontiers, 'Manual v2 compaction persists external CompactionRecord');
  var loadedRawAfter = JSON.parse(await csa.loadStoredConversationsUnified(mockExtCtx));
  assert.strictEqual(loadedRawAfter[0].messages.length, fullHistory.length, 'Stored message count remains 100% intact after v2 compaction');
  assert.ok(loadedRawAfter[0].messages[1].reasoning_content, 'Stored reasoning_content remains intact after v2 compaction');

  // Verify requestConversations attaches ephemeral v2CompactionCheckpoint banner on load without touching messages
  postedMsgs = [];
  await csSvc.requestConversations(fakeWebview, mockExtCtx);
  var loadConvMsg = postedMsgs.find(function findLoadMsg(m) { return m.type === 'loadConversations'; });
  assert.ok(loadConvMsg, 'requestConversations emits loadConversations');
  var hydratedList = JSON.parse(loadConvMsg.conversations);
  assert.ok(hydratedList[0].v2CompactionCheckpoint && hydratedList[0].v2CompactionCheckpoint.isV2, 'Loaded conversation includes v2CompactionCheckpoint banner');
  assert.strictEqual(hydratedList[0].messages.length, fullHistory.length, 'Hydrated UI conversation keeps all raw messages');

  postedMsgs = [];
  await cmpService.compactConversation({
    conversationId: 'short_manual', model: 'gpt-6-luna', provider: 'openai', contextWindow: 1000000,
    messages: [{ role: 'user', content: 'Hello', seq: 1 }, { role: 'assistant', content: 'Hi', seq: 2 }]
  }, fakeWebview, mockExtCtx);
  assert.strictEqual(postedMsgs[1].type, 'compactUnchanged');
  assert.ok(postedMsgs[1].context.input > 0);
  assert.strictEqual(postedMsgs.at(-1).active, false);

  // 2. Verify current date injection in main & subagent prompts (ISO YYYY-MM-DD)
  var todayIso = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0') + '-' + String(new Date().getDate()).padStart(2, '0');
  var builtMain = await pb.buildMessages([{ role: 'user', content: 'Hi' }], 'D:/ws', [], [], {}, '');
  assert.ok(builtMain[0].content.indexOf('## CURRENT DATE') !== -1 && builtMain[0].content.indexOf(todayIso) !== -1, 'Main system prompt injects current YYYY-MM-DD date');
  var builtSub = await pb.buildSubagentMessages('Check task', '', 'D:/ws', { name: 'Sub', id: 's1' });
  assert.ok(builtSub[0].content.indexOf('## CURRENT DATE') !== -1 && builtSub[0].content.indexOf(todayIso) !== -1, 'Subagent system prompt injects current YYYY-MM-DD date');

  // 3. Verify server-computed outcome counts in liveExecutionLedger
  var ledgerStr = lel.formatLiveExecutionLedger({
    invokedToolsMap: {
      read_file: { count: 4, succeeded: 4, failed: 0 },
      mcp__webfetch__fetch_web_content: { count: 3, succeeded: 2, failed: 1 }
    },
    toolOutcomeLedger: []
  });
  assert.doesNotMatch(ledgerStr, /always cite|do not estimate|recompute counts/i);
  assert.ok(ledgerStr.indexOf('succeeded=6') !== -1 && ledgerStr.indexOf('failed_or_interrupted=1') !== -1 && ledgerStr.indexOf('mcp_calls=3') !== -1, 'Live ledger computes exact succeeded/failed/mcp subtotals in code');

  // 4. Verify browser context pre-description check & clarified tool descriptions
  var brSt = bState.getBrowserState();
  var prevUrl = brSt.currentUrl;
  var prevPid = brSt.activePageId;
  var browserCtxStr = '';
  try {
    brSt.currentUrl = 'https://example.invalid';
    brSt.activePageId = 'p1';
    browserCtxStr = bcp.getBrowserContextSummary();
  } finally {
    brSt.currentUrl = prevUrl;
    brSt.activePageId = prevPid;
  }
  assert.ok(browserCtxStr.indexOf('NEVER describe visible page contents') !== -1, 'Browser context warns against reporting unverified or denied browser state');

  var vsBrowserToolList = vbDefs.getVscodeBrowserToolDefinitions();
  var openBrDef = vsBrowserToolList.find(function findOpenBr(t) { return t.name === 'openBrowserPage'; });
  assert.ok(openBrDef && openBrDef.description.indexOf('mcp__puppeteer__*') !== -1, 'openBrowserPage clarifies Integrated Browser vs headless Puppeteer');

  var builtinList = tc.getBuiltinToolDescriptors();
  var findRefDef = builtinList.find(function findRef(t) { return t.name === 'find_references'; });
  assert.ok(findRefDef && findRefDef.description.indexOf('~/.coderun/sandbox/') !== -1, 'find_references clarifies workspace-only LSP indexing vs sandbox');

  // 5. Verify replay benchmark acceptance metrics (U3/U4)
  var benchRows = cmpBench.runComparisonBenchmark();
  assert.strictEqual(benchRows.length, 2, 'Replay benchmark runs both sanitized fixtures');
  for (var bi = 0; bi < benchRows.length; bi++) {
    assert.strictEqual(benchRows[bi].v2Violations, 0, 'Replay benchmark has zero pairing violations for ' + benchRows[bi].name);
    assert.ok(benchRows[bi].v2ReductionPct >= 40, 'Replay benchmark reduces tokens by >= 40% (' + benchRows[bi].v2ReductionPct + '%) for ' + benchRows[bi].name);
    assert.strictEqual(benchRows[bi].deniedPreserved, true, 'Replay benchmark preserves denied outcome status for ' + benchRows[bi].name);
  }
}

async function verifyBug4EmergencyCompactionAndRecall() {
  var tcb = await import('../../src/extension/agents/prompt/toolContextBuilder.js');
  var b8k = rmb.resolveModelBudget({ window: 8192, modelName: 'gpt-4o' });
  var caps = pct.resolveProviderCapabilities('openai', 'gpt-4o', null);

  // 1. Two protected exchanges with tool outputs below inlineCapChars (~1276) whose combined tokens still exceed effectiveInputLimit
  var giantHist = [
    { role: 'user', kind: 'user', seq: 1, content: 'CONSTRAINT_GOAL_Z99: keep exact formatting' },
    { role: 'assistant', kind: 'assistant', seq: 2, content: 'Reading batch 1.', tool_calls: [
      { id: 'call_big_1a', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big1a.js"}' } },
      { id: 'call_big_1b', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big1b.js"}' } },
      { id: 'call_big_1c', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big1c.js"}' } },
      { id: 'call_big_1d', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big1d.js"}' } }
    ] },
    { role: 'tool', kind: 'tool', seq: 3, tool_call_id: 'call_big_1a', tool_name: 'read_file', content: 'BIG_ONE_A_' + 'A'.repeat(1150), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'tool', kind: 'tool', seq: 4, tool_call_id: 'call_big_1b', tool_name: 'read_file', content: 'BIG_ONE_B_' + 'B'.repeat(1150), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'tool', kind: 'tool', seq: 5, tool_call_id: 'call_big_1c', tool_name: 'read_file', content: 'BIG_ONE_C_' + 'C'.repeat(1150), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'tool', kind: 'tool', seq: 6, tool_call_id: 'call_big_1d', tool_name: 'read_file', content: 'BIG_ONE_D_' + 'D'.repeat(1150), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'assistant', kind: 'assistant', seq: 7, content: 'Reading batch 2.', tool_calls: [
      { id: 'call_big_2a', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big2a.js"}' } },
      { id: 'call_big_2b', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big2b.js"}' } },
      { id: 'call_big_2c', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big2c.js"}' } },
      { id: 'call_big_2d', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big2d.js"}' } }
    ] },
    { role: 'tool', kind: 'tool', seq: 8, tool_call_id: 'call_big_2a', tool_name: 'read_file', content: 'BIG_TWO_A_' + 'E'.repeat(1150), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'tool', kind: 'tool', seq: 9, tool_call_id: 'call_big_2b', tool_name: 'read_file', content: 'BIG_TWO_B_' + 'F'.repeat(1150), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'tool', kind: 'tool', seq: 10, tool_call_id: 'call_big_2c', tool_name: 'read_file', content: 'BIG_TWO_C_' + 'G'.repeat(1150), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'tool', kind: 'tool', seq: 11, tool_call_id: 'call_big_2d', tool_name: 'read_file', content: 'BIG_TWO_D_' + 'H'.repeat(1150), result: { outcomeStatus: 'succeeded', success: true } }
  ];
  var emRes = bw.buildWireMessages(giantHist, null, b8k, { systemPromptText: 'SYS', fixedTaxTokens: 2800 }, { planSummary: '1. Step A\n2. Step B\n3. Step C' }, caps);
  assert.strictEqual(emRes.status, 'emergency_compacted', 'Exceeding effectiveInputLimit in protected tail triggers emergency_compacted');
  assert.ok(emRes.metrics.afterTokens <= b8k.effectiveInputLimit, 'Emergency stage brings afterTokens (' + emRes.metrics.afterTokens + ') <= effectiveInputLimit (' + b8k.effectiveInputLimit + ')');
  assertStrictOneToOnePairing(emRes.wire, 'bug4_emergency_tail');
  var emJson = JSON.stringify(emRes.wire);
  assert.ok(emJson.indexOf('CONSTRAINT_GOAL_Z99') !== -1, 'Pinned goal text remains present after emergency stage');
  assert.ok(emJson.indexOf('recall_tool_result(') !== -1, 'Capped tail tool output leaves recall_tool_result stub');

  // 2. Impossible budget (fixedTaxTokens alone > effectiveInputLimit) returns budget_impossible instead of doomed wire
  var impRes = bw.buildWireMessages(giantHist.slice(0, 1), null, b8k, { systemPromptText: 'SYS', fixedTaxTokens: b8k.effectiveInputLimit + 500 }, null, caps);
  assert.strictEqual(impRes.status, 'budget_impossible', 'Impossible fixed budget returns budget_impossible');
  assert.ok(typeof impRes.error === 'string' && impRes.error.length > 0, 'budget_impossible provides explicit error message');

  // 3. tryCompactOnOverflow must not stop early when estimatedTokens still exceeds safeLowerWindow
  var ovTailHist = [
    { role: 'user', kind: 'user', seq: 1, content: 'Fix huge file' },
    { role: 'assistant', kind: 'assistant', seq: 2, content: 'Done 1', tool_calls: [{ id: 'c_o1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', kind: 'tool', seq: 3, tool_call_id: 'c_o1', tool_name: 'read_file', content: 'OLD_' + 'x'.repeat(2000), result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'assistant', kind: 'assistant', seq: 4, content: 'Done 2', tool_calls: [{ id: 'c_o2', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', kind: 'tool', seq: 5, tool_call_id: 'c_o2', tool_name: 'read_file', content: 'TAIL_' + 'y'.repeat(18000), result: { outcomeStatus: 'succeeded', success: true } }
  ];
  var ovMsgs = [{ role: 'system', content: 'SYS' }].concat(ovTailHist);
  var ovSessionCtx = { immutableUiMessages: ovTailHist.slice() };
  var ovCheck = cbg.tryCompactOnOverflow(ovMsgs, [], 8192, 'maximum context length is 2048 tokens', ovSessionCtx, 'sess_bug4_ov');
  assert.ok(ovCheck.estimatedTokens <= 2048 || ovCheck.budgetImpossible === true, 'tryCompactOnOverflow ensures result fits safeLowerWindow (2048) or marks budgetImpossible');

  // 4. Active-turn recall_tool_result reaches un-flushed immutableUiMessages even via wire-mapped strict9 tool_call_id
  var activeSessionCtx = {
    immutableUiMessages: giantHist,
    _wireIdToOrigId: { C00000001: 'call_big_1a' }
  };
  var activeToolCtx = tcb.buildToolContext('', 'sess_active_recall', null, activeSessionCtx, null, null);
  var activeRecGen = recallToolResultTool({ tool_call_id: 'C00000001', startChar: 0, endChar: 100 }, activeToolCtx);
  var activeRecRes = (await activeRecGen.next()).value;
  assert.strictEqual(activeRecRes.success, true, 'Active-turn recall_tool_result succeeds via wire-mapped tool_call_id');
  assert.ok(activeRecRes.content.indexOf('BIG_ONE_A_AAA') !== -1, 'Active-turn recall_tool_result returns full un-stubbed output from immutableUiMessages');
}

async function verifyBug7RuntimeNoticesPreserved() {
  var noticeHist = buildSyntheticTurnWithExchanges(10, 2200, false);
  var noticeMsg = {
    role: 'user',
    kind: 'notice',
    source: 'runtime_feedback',
    feedbackType: 'loop_hygiene',
    isSystemFeedback: true,
    content: '[SYSTEM RUNTIME NOTICE: EXECUTION GUARD]\nStop repeating read_file on missing.txt.'
  };
  var noticeSessCtx = {
    immutableUiMessages: noticeHist.slice(),
    config: { provider: 'openai', model: 'gpt-4o', contextLength: 8192 },
    activeRuntimeNotices: [noticeMsg]
  };
  var wireMsgs = [{ role: 'system', content: 'SYS' }].concat(noticeHist.map(function cloneN(m) { return Object.assign({}, m); })).concat([noticeMsg]);
  var resN = cbg.projectV2WireInLoop(wireMsgs, [], 6500, noticeSessCtx, 'sess_bug7');
  assert.strictEqual(resN.compacted, true, 'Bug 7 fixture triggers in-loop v2 projection');
  var serializedAfterProj = JSON.stringify(wireMsgs);
  assert.ok(serializedAfterProj.indexOf('Stop repeating read_file on missing.txt.') !== -1, 'Runtime notice remains in outgoing wire after v2 re-projection');
  var lastWireMsg = wireMsgs[wireMsgs.length - 1];
  assert.strictEqual(lastWireMsg.kind, undefined, 'Internal kind field is stripped from wire notice');
  assert.strictEqual(lastWireMsg.isSystemFeedback, undefined, 'Internal isSystemFeedback field is stripped from wire notice');
  var mirrorJson = JSON.stringify(noticeSessCtx.immutableUiMessages);
  assert.strictEqual(mirrorJson.indexOf('Stop repeating read_file'), -1, 'Runtime notice is never stored in immutableUiMessages');

  // Also verify Anthropic alternation merging preserves CODE REVIEW FEEDBACK notice without consecutive user turns
  var altHist = noticeHist.concat([{ role: 'user', kind: 'user', seq: 999, content: 'Follow up question' }]);
  var reviewNotice = {
    role: 'user',
    kind: 'notice',
    source: 'runtime_feedback',
    feedbackType: 'verification_review',
    isSystemFeedback: true,
    content: '[SYSTEM RUNTIME NOTICE: CODE REVIEW FEEDBACK]\nFix lint issue.'
  };
  var altSessCtx = {
    immutableUiMessages: altHist.slice(),
    config: { provider: 'anthropic', model: 'claude-3-7-sonnet', contextLength: 8192 },
    activeRuntimeNotices: [reviewNotice]
  };
  var altWireMsgs = [{ role: 'system', content: 'SYS' }].concat(altHist.map(function cloneAlt(m) { return Object.assign({}, m); })).concat([reviewNotice]);
  cbg.projectV2WireInLoop(altWireMsgs, [], 6500, altSessCtx, 'sess_bug7_alt');
  assert.ok(JSON.stringify(altWireMsgs).indexOf('Fix lint issue.') !== -1, 'Anthropic notice preserved in wire');
  for (var ai = 1; ai < altWireMsgs.length; ai++) {
    assert.ok(!(altWireMsgs[ai - 1].role === 'user' && altWireMsgs[ai].role === 'user'), 'No consecutive user messages after merging notice for alternation provider');
  }
}

async function verifyPinnedGoalAndMemoryRetention() {
  var sid = 'sess_pinned_goal_1';
  var turn1Prompt = 'Implement auth module CONSTRAINT_NO_ARROWS';
  await ce.gatherStartupContext(
    turn1Prompt, turn1Prompt, '', sid, false, { model: 'gpt-4o', provider: 'openai' },
    { agentId: 'root', agentType: 'root', role: 'coder', depth: 0 }, [], function noopEvt() {},
    { history: [] }
  );
  mm.recordFileCreated('src/auth.js', sid);
  mm.recordFileModified('src/index.js', sid);

  // Follow-up Turn 2 (isContinuation=false, non-empty history) must NOT wipe prior goal or changed files
  var turn1Hist = [
    { role: 'user', kind: 'user', seq: 1, content: turn1Prompt },
    { role: 'assistant', kind: 'assistant', seq: 2, content: 'Created auth module.' }
  ];
  var turn2Prompt = 'Now update tests';
  await ce.gatherStartupContext(
    turn2Prompt, turn2Prompt, '', sid, false, { model: 'gpt-4o', provider: 'openai' },
    { agentId: 'root', agentType: 'root', role: 'coder', depth: 0 }, [], function noopEvt() {},
    { history: turn1Hist }
  );

  assert.ok(mm.getFilesCreated(sid).indexOf('src/auth.js') !== -1, 'Follow-up turn preserves filesCreated in memoryManager');
  assert.ok(mm.getFilesModified(sid).indexOf('src/index.js') !== -1, 'Follow-up turn preserves filesModified in memoryManager');
  assert.ok(gt.getStatusReport(sid).indexOf('CONSTRAINT_NO_ARROWS') !== -1, 'goalTracker retains Turn 1 primaryGoal even without open workspace');

  // Heavy tool turns trigger Stage 4 compaction; pinned goal + instructions + files must remain in wire
  var heavyFollowUp = buildSyntheticTurnWithExchanges(10, 2200, false);
  heavyFollowUp[0].content = turn1Prompt;
  var maxSeq = heavyFollowUp[heavyFollowUp.length - 1].seq;
  heavyFollowUp.push({ role: 'user', kind: 'user', seq: maxSeq + 1, content: turn2Prompt });
  heavyFollowUp.push({
    role: 'assistant', kind: 'assistant', seq: maxSeq + 2, content: 'Updating test.',
    tool_calls: [{ id: 'c_pg_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }]
  });
  heavyFollowUp.push({
    role: 'tool', kind: 'tool', seq: maxSeq + 3, tool_call_id: 'c_pg_1', tool_name: 'read_file',
    content: 'test file body', result: { outcomeStatus: 'succeeded', success: true }
  });

  var sessCtx = {
    immutableUiMessages: heavyFollowUp.slice(),
    config: { provider: 'openai', model: 'gpt-4o', contextLength: 8192 },
    originalGoal: turn1Prompt,
    currentUserPrompt: turn2Prompt
  };
  var wireMsgs = [{ role: 'system', content: 'SYS_BASE' }].concat(heavyFollowUp.slice());
  await ce.refreshIterationContext(wireMsgs, 'thinking', sessCtx, sid, '');
  var compRes = cbg.projectV2WireInLoop(wireMsgs, [], 6500, sessCtx, sid);
  assert.strictEqual(compRes.compacted, true, 'Pinned goal fixture triggers compaction');

  var wireJson = JSON.stringify(wireMsgs);
  assert.ok(wireJson.indexOf('CONSTRAINT_NO_ARROWS') !== -1, 'Original Turn 1 goal constraint remains verbatim in outgoing wire after compaction');
  assert.ok(wireJson.indexOf('Now update tests') !== -1, 'Follow-up Turn 2 user instruction remains in outgoing wire');
  assert.ok(wireJson.indexOf('src/auth.js') !== -1, 'Changed file src/auth.js remains visible in active execution context');
}

async function verifySinglePipelineBugs1235() {
  // Bug 3: below_trigger still enforces sanitizeProviderWireWithMap (strict9 IDs, strip internal fields, requiresAlternation)
  var shortHist = [
    { role: 'user', kind: 'user', seq: 1, content: 'Start task' },
    {
      role: 'assistant', kind: 'assistant', seq: 2, content: 'Checking file',
      tool_calls: [{ id: 'very_long_noncompliant_tool_call_id_1234567890', type: 'function', function: { name: 'read_file', arguments: '{}' } }]
    },
    {
      role: 'tool', kind: 'tool', seq: 3, tool_call_id: 'very_long_noncompliant_tool_call_id_1234567890',
      tool_name: 'read_file', content: 'ok', result: { outcomeStatus: 'succeeded' }
    },
    { role: 'user', kind: 'user', seq: 4, content: 'Consecutive prior user msg' }
  ];
  var belowMistral = await pb.buildMessages('Follow-up prompt', {
    history: shortHist,
    provider: 'mistral',
    model: 'mistral-small'
  });
  var mistralAsst = belowMistral.find(function findMAsst(m) { return m.role === 'assistant' && m.tool_calls; });
  assert.ok(mistralAsst && /^[A-Za-z0-9]{9}$/.test(mistralAsst.tool_calls[0].id), 'Bug 3: below_trigger enforces Mistral strict9 tool_call_id');
  assert.strictEqual(belowMistral[1].seq, undefined, 'Bug 3: below_trigger strips internal seq field');
  assert.strictEqual(belowMistral[3].result, undefined, 'Bug 3: below_trigger strips internal result field');

  var belowAnthropic = await pb.buildMessages('Follow-up prompt', {
    history: shortHist,
    provider: 'anthropic',
    model: 'claude-3-7-sonnet'
  });
  for (var ai = 1; ai < belowAnthropic.length; ai++) {
    assert.ok(!(belowAnthropic[ai - 1].role === 'user' && belowAnthropic[ai].role === 'user'), 'Bug 3: below_trigger merges consecutive user messages when requiresAlternation=true');
  }

  // Bug 2: browserContext is never duplicated between systemContent and liveState
  var b2Hist = buildSyntheticTurnWithExchanges(8, 2000, false);
  var b2Built = await pb.buildMessages('Inspect browser', {
    history: b2Hist,
    provider: 'openai',
    model: 'gpt-4o',
    v2Budget: rmb.resolveModelBudget({ window: 8192, modelName: 'gpt-4o' }),
    knowledge: {
      browserContext: '## ACTIVE BROWSER CONTEXT\nURL: http://localhost:3000 (UNIQUE_BROWSER_MARKER_B2)'
    }
  });
  var b2SysText = String(b2Built[0].content || '');
  var b2Count = b2SysText.split('UNIQUE_BROWSER_MARKER_B2').length - 1;
  assert.strictEqual(b2Count, 1, 'Bug 2: browserContext appears exactly once in compacted startup prompt (found ' + b2Count + ')');

  // Bug 1 & Bug 5: startup budget includes toolSchemaTokens & shares exact calculation with contextBudgetGuard
  var sharedCfg = { provider: 'openai', model: 'gpt-4o', contextLength: 16384, maxTokens: 4096 };
  var unifiedRes = te.resolveUnifiedCompactionBudget(sharedCfg, {});
  assert.strictEqual(unifiedRes.budget.effectiveInputLimit, 12288, 'Bug 5: unified budget honors explicit maxTokens reserve (16384 - 4096 = 12288)');

  var capturedPbProj = null;
  var schemaHist = buildSyntheticTurnWithExchanges(5, 2200, false);
  await pb.buildMessages('Check budget with schema', {
    history: schemaHist,
    provider: 'openai',
    model: 'gpt-4o',
    providerConfig: sharedCfg,
    toolSchemaTokens: 6500,
    onV2Projection: function capB1(p) { capturedPbProj = p; }
  });
  assert.ok(capturedPbProj && capturedPbProj.status !== 'below_trigger', 'Bug 1: startup buildMessages accounts for 6500 toolSchemaTokens and compacts cleanly');

  var guardSessCtx = {
    immutableUiMessages: schemaHist.slice(),
    config: sharedCfg
  };
  var fakeTools = [{ type: 'function', function: { name: 't', parameters: { type: 'object', description: 'T'.repeat(24700) } } }];
  var guardMsgs = [{ role: 'system', content: 'SYS' }].concat(schemaHist.slice());
  var guardRes = cbg.tryAutoCompactInLoop(guardMsgs, fakeTools, unifiedRes.availableInputBudget, null, guardSessCtx, 'sess_bug5_parity');
  assert.strictEqual(guardRes.compacted, true, 'Bug 5: contextBudgetGuard uses identical unified budget with explicit maxTokens');
}

async function verifyBug8SystemCapsAndModelFallback() {
  // 1. Oversized optional system sections (MCP, Workspace Intelligence, Memory, Skills, Project Memory) are capped per section without truncating core prompt
  var hugeMcp = 'MCP_ENTRY_'.repeat(3000); // 30,000 chars
  var hugeWi = 'WI_NODE_'.repeat(3000);    // 24,000 chars
  var hugeProjMem = 'PROJ_MEM_'.repeat(2500); // 22,500 chars
  var hugeRelFiles = [];
  for (var rfi = 0; rfi < 120; rfi++) {
    hugeRelFiles.push('src/very_deep_path/file_' + rfi + '.js');
  }
  var b8BaseBuilt = await pb.buildMessages('Keep core task CORE_TASK_MARKER_B8', {
    provider: 'openai',
    model: 'gpt-4o'
  });
  var b8BaseLen = String(b8BaseBuilt[0].content || '').length;
  var b8Built = await pb.buildMessages('Keep core task CORE_TASK_MARKER_B8', {
    mcpContext: hugeMcp,
    skills: ['SKILL_DATA_' + 'S'.repeat(12000)],
    memory: ['MEM_ITEM_' + 'M'.repeat(10000)],
    knowledge: {
      workspaceIntelligence: hugeWi,
      projectMemory: hugeProjMem,
      relevantFiles: hugeRelFiles
    },
    provider: 'openai',
    model: 'gpt-4o'
  });
  var b8Sys = String(b8Built[0].content || '');
  var b8AddedChars = b8Sys.length - b8BaseLen;
  assert.ok(b8Sys.indexOf('MCP_ENTRY_') !== -1, 'Bug 8: capped MCP section retains prefix');
  assert.ok(b8AddedChars <= 32000 && b8Sys.length < 60000, 'Bug 8: per-section caps prevent unbounded systemContent explosion (added=' + b8AddedChars + ', total=' + b8Sys.length + ')');
  assert.ok(b8Sys.indexOf('CURRENT DATE') !== -1, 'Bug 8: core sections remain intact despite huge optional sections');
  assert.strictEqual(b8Sys.indexOf('file_99.js'), -1, 'Bug 8: relevantFiles list is capped to bounded count');

  // 2. Unknown model without contextLength falls back conservatively (<= 32768), while explicit contextLength/num_ctx always overrides
  var unknownDefault = te.getExtensionModelInputLimit('brand-new-unknown-model-v9', {});
  assert.ok(unknownDefault <= 32768 && unknownDefault >= 8192, 'Bug 8: unknown model uses conservative fallback (got ' + unknownDefault + ')');
  assert.strictEqual(te.getExtensionModelInputLimit('brand-new-unknown-model-v9', { contextLength: 262144 }), 262144, 'Bug 8: explicit contextLength overrides fallback');
  assert.strictEqual(te.getExtensionModelInputLimit('brand-new-unknown-model-v9', { num_ctx: 65536 }), 65536, 'Bug 8: explicit num_ctx overrides fallback');
}

async function verifyReleaseReadinessAndEdgeGaps() {
  // 1. USER RULES exempt from truncation (>= 22 KB stays intact), while MCP shows [truncated, N chars omitted
  var rulesDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rules-exempt-'));
  var longRuleBody = 'STRICT_USER_RULE_END_MARKER_Z9 ';
  var bigRulesText = 'RULE_START_A1 ' + 'X'.repeat(22000) + ' ' + longRuleBody;
  await fsp.writeFile(path.join(rulesDir, '.coderunrules'), bigRulesText, 'utf8');
  var rulesBuilt = await pb.buildMessages('Check rules exemption', {
    workspace: rulesDir,
    mcpContext: 'M'.repeat(20000),
    provider: 'openai',
    model: 'gpt-4o'
  });
  await fsp.rm(rulesDir, { recursive: true, force: true });
  var rulesSys = String(rulesBuilt[0].content || '');
  assert.ok(rulesSys.indexOf('RULE_START_A1') !== -1 && rulesSys.indexOf(longRuleBody.trim()) !== -1, 'USER RULES >= 22 KB is exempt from truncation');
  assert.ok(rulesSys.indexOf('[truncated, ') !== -1 && rulesSys.indexOf('chars omitted') !== -1, 'Truncated optional section includes [truncated, N chars omitted] marker');

  // 2. OpenRouter / provider snake_case context_length + context_window metadata overrides 32K fallback
  assert.strictEqual(te.getExtensionModelInputLimit('openrouter/custom-model', { context_length: 200000 }), 200000, 'Snake_case context_length overrides 32K fallback');
  assert.strictEqual(te.getExtensionModelInputLimit('compat/custom-model', { context_window: 131072 }), 131072, 'Snake_case context_window overrides 32K fallback');

  // 3. Pinned goal block with 50 verbose follow-ups stays bounded while keeping ORIGINAL GOAL + last 5 verbatim
  var manyPromptsSess = {
    immutableUiMessages: [{ role: 'user', kind: 'user', seq: 1, content: 'ORIGINAL_VERBATIM_CONSTRAINT_999' }],
    originalGoal: 'ORIGINAL_VERBATIM_CONSTRAINT_999',
    currentUserPrompt: 'FOLLOWUP_50_' + 'F'.repeat(600)
  };
  for (var fi = 1; fi <= 50; fi++) {
    manyPromptsSess.immutableUiMessages.push({
      role: 'user',
      kind: 'user',
      seq: fi * 2,
      content: 'FOLLOWUP_' + fi + '_' + 'F'.repeat(600)
    });
  }
  var pinned50 = ce.formatPinnedGoalBlock(manyPromptsSess, 'sess_50_followups');
  assert.ok(!pinned50.includes('ORIGINAL_VERBATIM_CONSTRAINT_999'), 'Earlier requests stay in history rather than becoming active instructions');
  assert.ok(pinned50.indexOf('FOLLOWUP_50_' + 'F'.repeat(600)) !== -1, '50-followup pinned block retains latest follow-up verbatim');
  assert.ok(!pinned50.includes('FOLLOWUP_46_'), 'No stale tasks in the active request');
  assert.ok(pinned50.length < 12000, '50-followup pinned block stays bounded (len=' + pinned50.length + ')');

  // 4. Unrelated second task in same chat when goalTracker holds stale Turn 1 checklist
  var sidUnrel = 'sess_unrelated_turn2';
  gt.initGoals('Build login page with CSS grid', sidUnrel);
  gt.syncWithPlan({ goal: 'Build login page', steps: [{ id: 1, status: 'in_progress', description: 'Style login form' }] }, sidUnrel);
  var unrelSess = {
    immutableUiMessages: [
      { role: 'user', kind: 'user', seq: 1, content: 'Build login page with CSS grid' },
      { role: 'assistant', kind: 'assistant', seq: 2, content: 'Working on login form.' },
      { role: 'user', kind: 'user', seq: 3, content: 'Unrelated task: inspect package.json scripts' }
    ],
    originalGoal: 'Build login page with CSS grid',
    currentUserPrompt: 'Unrelated task: inspect package.json scripts'
  };
  var unrelMsgs = [{ role: 'system', content: 'SYS' }].concat(unrelSess.immutableUiMessages.slice());
  await ce.refreshIterationContext(unrelMsgs, 'thinking', unrelSess, sidUnrel, '');
  var unrelSys = String(unrelMsgs[0].content || '');
  var idxLatest = unrelSys.indexOf('ACTIVE INSTRUCTION (LATEST TURN): Unrelated task: inspect package.json scripts');
  var idxChecklist = unrelSys.indexOf('## GOAL PROGRESS REPORT');
  assert.ok(idxLatest !== -1, 'Latest unrelated instruction highlighted explicitly in ACTIVE EXECUTION CONTEXT');
  assert.strictEqual(idxChecklist, -1, 'Unrelated turns must not inherit the previous plan from the goal tracker');

  // 5. executeStreamingModelTurn preserves notice across overflow retry AND clears in finally on error exit
  var retryHist = buildSyntheticTurnWithExchanges(8, 1200, false);
  var retryNotice = { role: 'user', kind: 'notice', source: 'runtime_feedback', isSystemFeedback: true, content: '[SYSTEM RUNTIME NOTICE: EXECUTION GUARD]\nKeep notice during retry' };
  var retrySess = {
    immutableUiMessages: retryHist.slice(),
    config: { provider: 'openai', model: 'gpt-4o', contextLength: 32768 },
    activeRuntimeNotices: [retryNotice]
  };
  var attemptCount = 0;
  var sawNoticeOnRetry = false;
  var retryProvider = {
    chat: function mockChat(cfg, msgs) {
      attemptCount++;
      if (JSON.stringify(msgs).indexOf('Keep notice during retry') !== -1 && attemptCount === 2) {
        sawNoticeOnRetry = true;
      }
      async function* gen() {
        if (attemptCount === 1) {
          throw new Error('400 maximum context length is 4096 tokens');
        }
        yield { content: 'Recovered ok' };
      }
      return gen();
    }
  };
  await st.executeStreamingModelTurn({
    provider: retryProvider,
    config: retrySess.config,
    messages: [{ role: 'system', content: 'SYS' }].concat(retryHist.slice()).concat([retryNotice]),
    activeToolDefinitions: [],
    signal: null,
    iteration: 2,
    sessionId: 'sess_stream_retry',
    sessionCtx: retrySess,
    sendEvent: function noopS() {},
    sendHistoryUpdate: function noopH() {},
    tokenManager: tmState.createTokenManager(),
    effectivePrompt: 'Retry',
    fullThinking: '',
    fullContent: '',
    lastActualPromptTokens: 0,
    lastRawPromptEstimate: 0,
    sessionUsage: tmState.createTokenManager().getSessionUsage(),
    handleStopRequest: function noopStop() { return {}; }
  });
  assert.strictEqual(attemptCount, 2, 'Overflow retry invoked provider.chat a second time');
  assert.strictEqual(sawNoticeOnRetry, true, 'Active runtime notice survives internal overflow retry');
  assert.strictEqual(retrySess.activeRuntimeNotices.length, 0, 'Active runtime notices cleared after successful stream turn');

  var errSess = {
    immutableUiMessages: [],
    config: { provider: 'openai', model: 'gpt-4o', contextLength: 32768 },
    activeRuntimeNotices: [{ role: 'user', kind: 'notice', content: 'stale error notice' }]
  };
  var throwingProvider = {
    chat: function mockFailChat() {
      async function* failGen() {
        throw new Error('Fatal socket failure');
      }
      return failGen();
    }
  };
  var caughtFatal = false;
  try {
    await st.executeStreamingModelTurn({
      provider: throwingProvider,
      config: errSess.config,
      messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'Hi' }],
      activeToolDefinitions: [],
      signal: null,
      iteration: 1,
      sessionId: 'sess_stream_err',
      sessionCtx: errSess,
      sendEvent: function noopS2() {},
      sendHistoryUpdate: function noopH2() {},
      tokenManager: tmState.createTokenManager(),
      effectivePrompt: 'Hi',
      fullThinking: '',
      fullContent: '',
      lastActualPromptTokens: 0,
      lastRawPromptEstimate: 0,
      sessionUsage: tmState.createTokenManager().getSessionUsage(),
      handleStopRequest: function noopStop2() { return {}; }
    });
  } catch (e) {
    caughtFatal = Boolean(e);
  }
  assert.strictEqual(caughtFatal, true, 'Fatal stream error rethrows cleanly');
  assert.strictEqual(errSess.activeRuntimeNotices.length, 0, 'finally clears activeRuntimeNotices even on thrown error');

  // 6. budget_impossible produces clear actionable UI error message via formatAgentApiError
  var biErr = new Error('Prompt exceeds model input budget (7200 tokens > 6144 limit) even after emergency compaction; cannot fit goal and required context.');
  biErr.code = 'BUDGET_IMPOSSIBLE';
  var biFormatted = aef.formatAgentApiError(biErr, { model: 'qwen2.5-coder:7b' }, 7200);
  assert.ok(biFormatted.indexOf('Cannot fit prompt and required system context') !== -1, 'budget_impossible error names what exceeded the window');
  assert.ok(biFormatted.indexOf('contextLength') !== -1 || biFormatted.indexOf('num_ctx') !== -1, 'budget_impossible error explains actionable next steps');

  // 6b. Pre-send safe-limit overflow emits context_warning WITHOUT throwing or blocking official provider call
  var warnEvents = [];
  var providerCalledWhenOverBudget = false;
  var massivePrompt = 'CONSTRAINT_KEEP_RUNNING ' + 'X'.repeat(40000);
  var overSafeSess = {
    immutableUiMessages: [{ role: 'user', kind: 'user', seq: 1, content: massivePrompt }],
    config: { provider: 'openai', model: 'gpt-4o', contextLength: 8192 },
    systemPromptMessage: { role: 'system', content: 'SYS' }
  };
  var mockAcceptingProvider = {
    chat: function mockAcceptChat() {
      providerCalledWhenOverBudget = true;
      async function* acceptGen() {
        yield { content: 'Provider accepted request despite local estimate.' };
      }
      return acceptGen();
    }
  };
  var overRes = await st.executeStreamingModelTurn({
    provider: mockAcceptingProvider,
    config: overSafeSess.config,
    messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: massivePrompt }],
    activeToolDefinitions: [],
    signal: null,
    iteration: 1,
    sessionId: 'sess_over_safe_warn',
    sessionCtx: overSafeSess,
    sendEvent: function onOverEv(ev) { warnEvents.push(ev); },
    sendHistoryUpdate: function noopOverH() {},
    tokenManager: tmState.createTokenManager(),
    effectivePrompt: massivePrompt,
    fullThinking: '',
    fullContent: '',
    lastActualPromptTokens: 0,
    lastRawPromptEstimate: 0,
    sessionUsage: tmState.createTokenManager().getSessionUsage(),
    handleStopRequest: function noopOverStop() { return {}; }
  });
  assert.strictEqual(providerCalledWhenOverBudget, true, 'Agent proceeds to call official provider when only local pre-send estimate exceeds safe limit');
  assert.strictEqual(overRes.iterationContent, 'Provider accepted request despite local estimate.', 'Model response streams normally without agent precheck abort');
  assert.ok(warnEvents.some(function isCtxWarn(ev) { return ev && ev.type === 'context_warning' && ev.message.indexOf('no error from official provider') !== -1; }), 'Emits non-blocking context_warning naming safe-limit exceedance without official provider error');

  // 7. End-to-end small num_ctx (6144) local-model final wire retains goal constraint + strict 1:1 tool pairs
  var smallCtxCfg = { provider: 'ollama', model: 'qwen2.5-coder:7b', num_ctx: 6144 };
  var smallHist = buildSyntheticTurnWithExchanges(8, 1800, false);
  smallHist[0].content = 'CONSTRAINT_NO_ARROWS_PLAIN_JS build parser module';
  var smallGiantCall = { id: 'c_small_giant', type: 'function', function: { name: 'read_file', arguments: '{"file_path":"big.js"}' } };
  smallHist.push({ role: 'assistant', kind: 'assistant', seq: smallHist.length + 1, content: 'Reading large file', tool_calls: [smallGiantCall] });
  smallHist.push({ role: 'tool', kind: 'tool', seq: smallHist.length + 2, tool_call_id: 'c_small_giant', tool_name: 'read_file', content: 'BIG_LINE\n'.repeat(1600), result: { outcomeStatus: 'succeeded', success: true } });

  var liveWire = await pb.buildMessages('Continue implementing CONSTRAINT_NO_ARROWS_PLAIN_JS', {
    history: smallHist,
    provider: 'ollama',
    model: 'qwen2.5-coder:7b',
    providerConfig: smallCtxCfg
  });
  var smallSessCtx = {
    immutableUiMessages: smallHist.slice(),
    config: smallCtxCfg,
    originalGoal: smallHist[0].content,
    currentUserPrompt: 'Continue implementing CONSTRAINT_NO_ARROWS_PLAIN_JS'
  };
  await ce.refreshIterationContext(liveWire, 'thinking', smallSessCtx, 'sess_small_ctx', '');
  cbg.projectV2WireInLoop(liveWire, [], 4096, smallSessCtx, 'sess_small_ctx');
  assertStrictOneToOnePairing(liveWire, 'small_num_ctx_final_wire');
  assert.ok(JSON.stringify(liveWire).indexOf('CONSTRAINT_NO_ARROWS_PLAIN_JS') !== -1, 'Final outgoing wire under num_ctx=6144 retains constraint verbatim');
}

async function verify1MCeilingImageEstimateAndWindowsRename() {
  // 1. Default working ceiling & gpt-6-luna 1M-token effectiveInputLimit end-to-end
  assert.strictEqual(cc.COMPACTION_CONSTANTS.WORKING_CEILING_DEFAULT, 1000000, 'Default compaction workingCeiling raised to 1,000,000 tokens');
  var unifiedGpt6 = te.resolveUnifiedCompactionBudget({ model: 'gpt-6-luna', provider: 'openai' });
  assert.strictEqual(unifiedGpt6.modelInputLimit, 1047576, 'gpt-6-luna resolves 1M class input window');
  assert.strictEqual(unifiedGpt6.availableInputBudget, 1000000, 'effectiveInputLimit allows full 1,000,000 working ceiling');
  var prevWin1M = globalThis.window;
  if (!globalThis.window) globalThis.window = {};
  try {
    var uiCtxMod = await import('../../src/UI/manager/chats/chatContextState.js');
    assert.strictEqual(uiCtxMod.getModelContextLimit('gpt-6-luna'), 1047576, 'UI known-model resolver mirrors 1M gpt-6 window');
  } finally {
    if (prevWin1M === undefined) delete globalThis.window;
    else globalThis.window = prevWin1M;
  }

  // 2. estimateMessageRawTokens does not inflate base64 image data URIs as text tokens
  var imgMsg = {
    role: 'user',
    content: [
      { type: 'text', text: 'Inspect screenshot' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(1000000) } }
    ]
  };
  var rawImgTok = gh.estimateMessageRawTokens(imgMsg);
  assert.ok(rawImgTok < 5000, '1 MB base64 image block estimates ~1500 tokens instead of 380K+ text tokens (got ' + rawImgTok + ')');

  // 3. Stage 6 shrinks huge protected-tail tool_calls args and does not false-trigger budget_impossible on a 250K prompt under 1M ceiling
  var bigWriteHist = [
    { role: 'user', kind: 'user', seq: 1, content: 'Update large module safely' },
    { role: 'assistant', kind: 'assistant', seq: 2, content: 'Writing file...', tool_calls: [{ id: 'c_big_w1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ file_path: 'big.js', content: 'X'.repeat(60000) }) } }] },
    { role: 'tool', kind: 'tool', seq: 3, tool_call_id: 'c_big_w1', tool_name: 'write_file', content: 'OK', result: { outcomeStatus: 'succeeded', success: true } },
    { role: 'assistant', kind: 'assistant', seq: 4, content: 'Done first', tool_calls: [{ id: 'c_big_w2', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ file_path: 'big2.js', content: 'Y'.repeat(60000) }) } }] },
    { role: 'tool', kind: 'tool', seq: 5, tool_call_id: 'c_big_w2', tool_name: 'write_file', content: 'OK', result: { outcomeStatus: 'succeeded', success: true } }
  ];
  var tightBudget = rmb.resolveModelBudget({ window: 10000, workingCeiling: 10000 });
  var stage6Proj = bw.buildWireMessages(bigWriteHist, null, tightBudget, { systemPromptText: 'SYS', fixedTaxTokens: 200 }, null, {});
  assert.ok(stage6Proj.status !== 'budget_impossible', 'Stage 6 shrinks protected-tail tool_calls args instead of triggering budget_impossible (' + stage6Proj.status + ')');
  assert.strictEqual(JSON.stringify(stage6Proj.wire).indexOf('X'.repeat(2000)), -1, 'Oversized tail write_file argument omitted during Stage 6 trim');

  // 4. Windows rename retry succeeds even across transient target replacement
  var tmpWinDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cr-win-ren-'));
  try {
    var srcTmp = path.join(tmpWinDir, 'chat.json.tmp.1');
    var dstFile = path.join(tmpWinDir, 'chat.json');
    await fsp.writeFile(dstFile, '{"v":1}', 'utf8');
    await fsp.writeFile(srcTmp, '{"v":2}', 'utf8');
    await csa.renameWithWindowsRetry(srcTmp, dstFile);
    assert.strictEqual(await fsp.readFile(dstFile, 'utf8'), '{"v":2}', 'renameWithWindowsRetry atomically replaces target file');
  } finally {
    await fsp.rm(tmpWinDir, { recursive: true, force: true });
  }
}

// Regression check: host-hydrated userPrompt never doubles under alternation caps and forwardHistoryUpdate never duplicates user/final bot messages
async function verifyNoUserPromptDoublingOrMirrorLoopDupes() {
  var promptStr = 'Demonstrate all tools without OCR.';
  var hydratedHist = [{ role: 'user', kind: 'user', seq: 1, content: promptStr }];
  var builtWire = await pb.buildMessages(promptStr, {
    history: hydratedHist,
    provider: 'compatible:aigrants',
    model: 'gpt-6-luna',
    providerConfig: { provider: 'compatible:aigrants', model: 'gpt-6-luna', contextLength: 1047576 }
  });
  var userItems = builtWire.filter(function onlyUsr(m) { return m && m.role === 'user'; });
  assert.strictEqual(userItems.length, 1, 'buildMessages keeps exactly 1 user turn when hydrated history already ends with userPrompt');
  assert.strictEqual(userItems[0].content, promptStr, 'requiresAlternation never merges duplicate userPrompt text');

  // Simulate multi-iteration tool loop calling forwardHistoryUpdate + projectV2WireInLoop + final assistant completion
  var loopCtx = {
    config: { provider: 'compatible:aigrants', model: 'gpt-6-luna' },
    systemPromptMessage: builtWire[0]
  };
  uh.seedImmutableUiHistory(loopCtx, hydratedHist);
  uh.ensureTurnUserPromptInMirror(loopCtx, promptStr, { model: 'gpt-6-luna', provider: 'compatible:aigrants' });
  assert.strictEqual(loopCtx.immutableUiMessages.length, 1, 'Mirror starts with single user prompt');

  var emittedBatches = [];
  function captureEvent(ev) {
    if (ev && ev.type === 'chat_history_update') emittedBatches.push(ev.messages);
  }
  for (var iter = 1; iter <= 6; iter++) {
    hs.forwardHistoryUpdate(builtWire, builtWire.length, captureEvent, loopCtx, loopCtx.config);
    var asstStep = {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'tc_demo_' + iter, type: 'function', function: { name: 'list_directory', arguments: '{"path":"."}' } }]
    };
    var toolStep = {
      role: 'tool',
      tool_call_id: 'tc_demo_' + iter,
      tool_name: 'list_directory',
      content: 'ok ' + iter,
      result: { success: true, content: 'ok ' + iter }
    };
    builtWire.push(asstStep);
    hs.forwardHistoryUpdate(builtWire, builtWire.length, captureEvent, loopCtx, loopCtx.config);
    builtWire.push(toolStep);
    builtWire.push({
      role: 'user',
      kind: 'notice',
      source: 'tool_visual_observation',
      isSystemFeedback: true,
      content: '[SCREENSHOT CAPTURED] ok'
    });
    hs.forwardHistoryUpdate(builtWire, builtWire.length, captureEvent, loopCtx, loopCtx.config);
  }
  var finalBot = { role: 'assistant', content: 'Completed a safe tool tour.' };
  builtWire.push(finalBot);
  hs.forwardHistoryUpdate(builtWire, builtWire.length, captureEvent, loopCtx, loopCtx.config);
  // Simulate finally sendHistoryUpdate
  hs.forwardHistoryUpdate(builtWire, builtWire.length, captureEvent, loopCtx, loopCtx.config);

  var finalMirrorUsers = loopCtx.immutableUiMessages.filter(function fU(m) { return m && m.role === 'user'; });
  var finalMirrorPlainAssts = loopCtx.immutableUiMessages.filter(function fA(m) {
    return m && m.role === 'assistant' && (!m.tool_calls || m.tool_calls.length === 0) && m.content === 'Completed a safe tool tour.';
  });
  assert.strictEqual(finalMirrorUsers.length, 1, 'Mirror keeps exactly 1 user prompt across 19 forwardHistoryUpdate calls');
  assert.strictEqual(finalMirrorPlainAssts.length, 1, 'Final plain-text assistant reply never duplicates across review+finally syncs');
}

export async function runCompactionV2EngineTests() {
  await verifyCoreProjectionAndHygieneInvariants();
  await verifySixteenListAcceptanceAndPromptBuilder();
  await verifyPerformanceRecallAndGuards();
  await verifyEndToEndWiringAndFollowUps();
  await verifyBug4EmergencyCompactionAndRecall();
  await verifyBug7RuntimeNoticesPreserved();
  await verifyPinnedGoalAndMemoryRetention();
  await verifySinglePipelineBugs1235();
  await verifyBug8SystemCapsAndModelFallback();
  await verifyReleaseReadinessAndEdgeGaps();
  await verify1MCeilingImageEstimateAndWindowsRename();
  await verifyNoUserPromptDoublingOrMirrorLoopDupes();
  console.log('✓ PR B3/B4 Passed: Pure 4-stage engine, active step-fold, strict9/alternation wire sanitizer, <100ms 1000-msg bench, recall_tool_result, 16-list acceptance, and end-to-end wiring verified.');
}
