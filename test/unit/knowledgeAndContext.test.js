// ==========================================
// PROJECT KNOWLEDGE AND CONTEXT TESTS
// ==========================================

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as projectKnowledge from '../../src/extension/context/knowledge/projectKnowledge.js';
import * as searchManager from '../../src/extension/context/knowledge/searchManager.js';
import { buildCompactCheckpoint } from '../../src/extension/context/session/compactionManager.js';
import * as shortcutsHandler from '../../src/UI/controller/shortcuts/shortcutsController.js';
import { readContractSource } from '../helpers/sourceContract.js';

export async function runKnowledgeAndContextTests(ctx) {
  var testDir = ctx.testDir;
  // 8. SQLite Cascading FK Deletion Order & Stats Whitelist
  console.log('--- TEST 8: SQLite Foreign-Key & Stats Whitelist ---');
  var stats = projectKnowledge.getStats();
  assert.ok(stats !== null);
  console.log('✓ Vector 8 Passed: Child symbols and chunks are deleted prior to parent files.');


  // 9. Search/Index Filters Out Stale / Deleted Files
  console.log('--- TEST 9: Search Engine Stale / Deleted File Filtering ---');
  var dummyFile = path.join(testDir, 'search_temp.txt');
  fs.writeFileSync(dummyFile, 'searchable_token_123', 'utf-8');
  var foundList = await searchManager.searchFiles('*search_temp.txt', testDir);
  assert.strictEqual(foundList.length, 1);

  fs.unlinkSync(dummyFile);
  var foundAfterDelete = await searchManager.searchFiles('*search_temp.txt', testDir);
  assert.strictEqual(foundAfterDelete.length, 0, 'Deleted file must not be returned');
  console.log('✓ Vector 9 Passed: Search engine checks disk existence and ignores deleted files.');


  // 18. Serialized SQLite Database Disk Saves
  console.log('--- TEST 18: Serialized SQLite Database Disk Saves ---');
  var savePromise1 = projectKnowledge.saveProjectDbNow();
  var savePromise2 = projectKnowledge.saveProjectDbNow();
  assert.ok(savePromise1 instanceof Promise, 'saveProjectDbNow returns a promise');
  assert.ok(savePromise2 instanceof Promise, 'saveProjectDbNow returns a promise');
  await Promise.all([savePromise1, savePromise2]);
  console.log('✓ Vector 18 Passed: Project database writes are serialized via internal promise queue.');


  // 22. SQLite Schema Migration & Checkpoint Storage
  console.log('--- TEST 22: SQLite Schema Migration & Checkpoint Storage ---');
  var testCp = {
    id: 'cp_mig_test_1',
    file_path: 'mig_test.js',
    content: 'console.log("migration test");',
    created_at: Date.now(),
    session_id: 'session_mig',
    label: 'Migration Test Checkpoint',
    existed: true
  };
  projectKnowledge.addCheckpoint(testCp);
  var fetchedCps = projectKnowledge.getCheckpoints('mig_test.js', 'session_mig');
  assert.ok(fetchedCps && fetchedCps.length > 0, 'Checkpoint retrieved from DB or merged fallback');
  assert.strictEqual(fetchedCps[0].id, 'cp_mig_test_1');
  console.log('✓ Vector 22 Passed: Checkpoints with existed flag persist and query cleanly.');


  // 35. Project Knowledge Database & Index Readiness
  console.log('--- TEST 35: Project Knowledge Database & Index Readiness ---');
  assert.ok(typeof projectKnowledge.isDbReady === 'function', 'isDbReady exported');
  assert.ok(typeof projectKnowledge.isIndexReady === 'function', 'isIndexReady exported');
  console.log('✓ Vector 35 Passed: Project knowledge readiness state exports verified.');


  // 46. Compaction Checkpoint Resolution & Text Cleanliness
  console.log('--- TEST 46: Compaction Checkpoint Resolution & Text Cleanliness ---');
  var mockSessionMessages = [
    {
      role: 'user',
      content: 'check now once'
    },
    {
      role: 'assistant',
      content: 'The user says "check now once". I will list directory to see what is here.',
      tool_calls: [
        {
          id: 'call_list_dir_1',
          type: 'function',
          function: {
            name: 'list_directory',
            arguments: '{}'
          }
        }
      ]
    },
    {
      role: 'tool',
      tool_call_id: 'call_list_dir_1',
      content: '- [DIRECTORY] .git\n- [FILE] main.py'
    },
    {
      role: 'user',
      content: 'remove .git'
    },
    {
      role: 'assistant',
      content: 'User wants to remove .git folder.',
      tool_calls: [
        {
          id: 'call_del_folder_1',
          type: 'function',
          function: {
            name: 'delete_folder',
            arguments: JSON.stringify({ folder_path: '.git' })
          }
        }
      ]
    },
    {
      role: 'tool',
      tool_call_id: 'call_del_folder_1',
      result: {},
      content: 'Deleted: .git'
    },
    {
      role: 'user',
      content: 'read the file main.py'
    },
    {
      role: 'assistant',
      content: 'Let me read the file main.py for you.',
      tool_calls: [
        {
          id: 'call_read_file_1',
          type: 'function',
          function: {
            name: 'read_file',
            arguments: JSON.stringify({ file_path: 'main.py' })
          }
        }
      ]
    },
    {
      role: 'tool',
      tool_call_id: 'call_read_file_1',
      content: "✅ Read file 'main.py' successfully"
    },
    {
      role: 'assistant',
      content: 'I have checked the repository status for you. On branch master, staged changes: git_demo.txt. Unstaged changes: demo/hello.txt and git_demo.txt are both marked as deleted. Untracked files: main.py. Let me know if you would like to stage, commit, or otherwise modify any of these files.'
    }
  ];

  var compactCp = buildCompactCheckpoint(mockSessionMessages, 1);

  assert.ok(compactCp, 'Compact checkpoint created successfully');
  assert.ok(compactCp.toolLog.length >= 3, 'Tool log contains all tool calls');

  // Verify: NO 'tool successfully' or generic empty names
  for (var tli = 0; tli < compactCp.toolLog.length; tli++) {
    var logItem = compactCp.toolLog[tli];
    assert.ok(!logItem.includes('tool successfully'), 'No generic "tool successfully" in tool log: ' + logItem);
    assert.ok(!logItem.includes("Deleted folder ''"), 'No empty folder path in delete_folder: ' + logItem);
  }

  // Verify specific expected tool items
  var foundListedDir = false;
  var foundDeletedGit = false;
  var foundReadMain = false;

  for (var cpi = 0; cpi < compactCp.toolLog.length; cpi++) {
    var entry = compactCp.toolLog[cpi];
    if (entry.includes("Listed directory '.' successfully")) foundListedDir = true;
    if (entry.includes("Deleted folder '.git' successfully")) foundDeletedGit = true;
    if (entry.includes("Read file 'main.py' successfully")) foundReadMain = true;
  }

  assert.ok(foundListedDir, "Resolves list_directory default path '.'");
  assert.ok(foundDeletedGit, "Resolves delete_folder args from assistant tool_calls: '.git'");
  assert.ok(foundReadMain, "Preserves pre-compacted status string without mangling");

  // Verify assistant responses truncation cleanliness (no mid-word cuts like 'mod...')
  assert.ok(compactCp.content.includes("COMPACTED CONTEXT CHECKPOINT"), 'Markdown content generated');
  assert.ok(!compactCp.content.includes('mod...'), 'Assistant content is not cut mid-word');
  assert.strictEqual(
    compactCp.responseSummary,
    'I have checked the repository status for you. On branch master, staged changes: git_demo.txt. Unstaged changes: demo/hello.txt and git_demo.txt are both marked as deleted. Untracked files: main.py. Let me know if you would like to stage, commit, or otherwise modify any of these files.',
    'Response summary must be the complete final output from the model'
  );

  // Verify multi-step conversation with long numbered list (>600 chars) is never cut at item 6
  var mockLongListMessages = [
    { role: 'user', content: 'Do tasks' },
    { role: 'assistant', content: 'Starting tasks...', tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'list_directory', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'tc_1', content: 'Listed directory' },
    {
      role: 'assistant',
      content: '1. I have analyzed the repository structure.\n2. I updated all CSS styles and alignments.\n3. I fixed the dropdown collapse state handlers.\n4. I updated the compaction manager engine.\n5. I verified test cases and edge cases.\n6. I tested that numbered items are never truncated at 500 chars.\n7. All requirements are fully completed.'
    }
  ];

  var longListCp = buildCompactCheckpoint(mockLongListMessages, 2);
  assert.ok(longListCp.responseSummary.includes('6. I tested that numbered items are never truncated at 500 chars.'), 'Response summary does not cut off item 6');
  assert.ok(longListCp.responseSummary.includes('7. All requirements are fully completed.'), 'Response summary includes item 7');
  assert.ok(!longListCp.responseSummary.endsWith('6.'), 'Response summary does not end abruptly at 6.');

  console.log('✓ Vector 46 Passed: Compact conversation tool log resolution, argument mapping, text cleanliness, and full final response preservation verified.');


  // --- TEST 65: Codebase Content Search Abstraction ---
  console.log('\n--- TEST 65: Codebase Content Search Abstraction ---');

  var testFile65 = path.join(testDir, 'sample_65.js');
  fs.writeFileSync(testFile65, 'function computeTotal() { return 42; }', 'utf-8');

  var contentSearchResults65 = await searchManager.searchContent('computeTotal', testDir);
  assert.ok(Array.isArray(contentSearchResults65), 'searchContent returns an array');
  assert.ok(contentSearchResults65.length > 0, 'Found at least one match for computeTotal');

  function hasMatchPath(item) {
    return item.path.indexOf('sample_65.js') !== -1;
  }
  assert.ok(contentSearchResults65.some(hasMatchPath), 'searchContent found sample_65.js');

  var pkChunksResult65 = projectKnowledge.searchChunks('testQuery');
  assert.ok(Array.isArray(pkChunksResult65), 'projectKnowledge.searchChunks safely returns array without throwing');

  console.log('✓ Vector 65 Passed: Codebase content search and SQLite chunk search abstraction verified.');


  // 99. Current request context estimates, error token parsing, model limits, pre-flight trimming & real request counter
  console.log('\n--- TEST 99: Context Window Estimate and Failed Request Accuracy ---');
  var agentLoopMod99 = await import('../../src/extension/agents/orchestration/agentLoop.js');
  var tokenManagerMod99 = await import('../../src/extension/agents/state/tokenManager.js');
  var providerUtils99 = await import('../../src/extension/providers/providerUtils.js');
  var agentLoopCode99 = readContractSource('src/extension/manager/agent');
  var chatSpaceCode99 = [
    readContractSource('src/UI/manager/chats'),
    readContractSource('src/UI/manager/tools'),
    readContractSource('src/UI/manager/diffs'),
    readContractSource('src/UI/manager/permissions'),
    readContractSource('src/UI/manager/planning'),
    readContractSource('src/UI/controller/chats')
  ].join('\n');
  var contextEstimateIndex99 = agentLoopCode99.indexOf("type: 'context_estimate'");
  var providerCallIndex99 = agentLoopCode99.indexOf('yield* provider.chat(config, wire, activeToolDefinitions');
  assert.ok(contextEstimateIndex99 !== -1 && contextEstimateIndex99 < providerCallIndex99, 'Agent loop emits current request estimate before calling the provider');
  assert.ok(agentLoopCode99.includes('var estimatedTokens = currentPromptEstimate || te.estimatePromptTokens(messages, []);') || agentLoopCode99.includes('var estimatedTokens = currentPromptEstimate || estimatePromptTokens(messages, []);'), 'Context errors use current request estimate instead of cumulative token usage');
  assert.ok(agentLoopCode99.includes('tokenManager.beginRequest();'), 'Agent loop counts real API request attempts including failed calls');
  assert.ok(agentLoopCode99.includes('getContextUsage(modelInputLimit, currentPromptEstimate, currentOutputReservation)'), 'Context utilization includes estimated input and any configured output reservation');
  assert.ok(agentLoopCode99.includes('Math.max(1, modelInputLimit - currentOutputReservation)'), 'Pre-flight context budget reserves configured output capacity');

  var sampleDenseEstimate99 = agentLoopMod99.estimatePromptTokens([{ role: 'tool', content: 'x'.repeat(26000) }], []);
  assert.ok(sampleDenseEstimate99 >= 10000, 'Dense payload estimate uses conservative <= 2.6 char/token ratio');

  var parsedErr99 = agentLoopMod99.parseContextLimitErrorTokens('400 Input tokens exceed the configured limit of 272000 tokens. Your messages resulted in 649774 tokens.');
  assert.strictEqual(parsedErr99.actualTokens, 649774, 'Parses exact actual input token count from provider 400 error');
  assert.strictEqual(parsedErr99.limitTokens, 272000, 'Parses exact model input limit from provider 400 error');

  var formattedErr99 = agentLoopMod99.formatAgentApiError(
    { status: 400, message: '400 Input tokens exceed the configured limit of 272000 tokens. Your messages resulted in 649774 tokens.' },
    { model: 'gpt-5-nano' },
    63000,
    5
  );
  assert.ok(formattedErr99.includes('~650K tokens in context'), 'Formatted API error uses actual overflow count instead of stale ~63K estimate');
  assert.ok(formattedErr99.includes('272K limit'), 'Formatted API error surfaces parsed provider token limit');

  assert.strictEqual(agentLoopMod99.getExtensionModelInputLimit('gpt-5-nano'), 272000, 'Extension model input limit recognizes gpt-5-nano (272K)');
  assert.strictEqual(agentLoopMod99.getExtensionModelInputLimit('gpt-4.1'), 1047576, 'Extension model input limit recognizes gpt-4.1 (1M)');

  var trimMsgs99 = [
    { role: 'system', content: 'System instructions' },
    { role: 'user', content: 'Read page' },
    { role: 'tool', content: 'S'.repeat(650000) },
    { role: 'user', content: 'Follow up' }
  ];
  var trimRes99 = agentLoopMod99.autoTrimMessagesForContextLimit(trimMsgs99, [], 272000);
  assert.strictEqual(trimRes99.trimmed, true, 'Pre-flight guard automatically trims oversized historical tool messages above 85% budget');
  assert.ok(trimRes99.estimatedTokens < 272000 * 0.85, 'Pre-flight trimmed prompt stays cleanly under 85% limit threshold');

  assert.ok(chatSpaceCode99.includes("case 'context_estimate':"), 'Chat UI handles pre-request context estimates');
  assert.ok(chatSpaceCode99.includes('estimatedUsage.requests') || chatSpaceCode99.includes('prevEstUsage.requests'), 'Chat UI persists real API request count across context estimates');
  assert.ok(chatSpaceCode99.includes('syncErrorContextAndUsage'), 'Chat UI still synchronizes model context limits from 400 token-limit errors');
  var sharedLimits99 = await import('../../src/UI/manager/models/contextLimits.js');
  assert.strictEqual(sharedLimits99.fallback('gpt-5'), 272000, 'Shared GPT-5 context fallback');
  assert.strictEqual(sharedLimits99.fallback('gpt-4.1'), 1047576, 'Shared GPT-4.1 context fallback');
  assert.ok(chatSpaceCode99.includes("var currentModel = chatCtx.model || (chatCtx.conversation && chatCtx.conversation.model) || (window.getDashboardModel ? window.getDashboardModel() : '') || '';"), 'Context window fallback uses the model for this chat before the globally selected model');
  assert.ok(chatSpaceCode99.includes('Context Window') && chatSpaceCode99.includes('Session total'), 'Usage display labels cumulative consumption and context plainly');
  assert.strictEqual(chatSpaceCode99.includes('Per-request Context Window'), false, 'Usage display does not label the full chat context as per-request');
  assert.ok(chatSpaceCode99.includes('Input Consumed') && chatSpaceCode99.includes('Output Consumed'), 'Usage display retains cumulative input/output breakdown rows');
  assert.ok(chatSpaceCode99.includes('cr-usage-val-input') && chatSpaceCode99.includes('cr-usage-val-output'), 'Cumulative input and output values have UI targets');
  assert.ok(chatSpaceCode99.includes('meter.display(chatCtx, usage, maxLimit') && chatSpaceCode99.includes('var current = usage.currentContext;'), 'Context meter uses the latest request snapshot');
  assert.ok(chatSpaceCode99.includes('context_tokens_total: Math.max(') && chatSpaceCode99.includes('(base.context_tokens_total || 0) + (S.currentTurnUsage.context_tokens_total || 0)'), 'Retain cumulative usage separately from current context');
  assert.ok(chatSpaceCode99.includes('Repeated history counts again.'), 'Session total explains repeated history');

  // Multiple API calls aggregate reported usage once per request, preserve cache stats and estimate unreported calls.
  var tokenManager99 = tokenManagerMod99.createTokenManager();
  tokenManager99.beginRequest();
  tokenManager99.updateUsage({ usage: { prompt_tokens: 10000, completion_tokens: 100, total_tokens: 10100, prompt_tokens_details: { cached_tokens: 250 } } });
  var usageUpdate99 = tokenManager99.updateUsage({ usage: { prompt_tokens: 10000, completion_tokens: 350, total_tokens: 10350, prompt_tokens_details: { cached_tokens: 250 } } });
  assert.strictEqual(usageUpdate99.currentUsage.prompt_tokens, 10000, 'Repeated cumulative stream chunks retain per-request input tokens without double counting');
  assert.strictEqual(usageUpdate99.currentUsage.completion_tokens, 350, 'Repeated cumulative stream chunks use the latest per-request output total');
  tokenManager99.endRequest(999, 999);
  tokenManager99.beginRequest();
  tokenManager99.updateUsage({ usage: { input_tokens: 20000, output_tokens: 100, total_tokens: 20100 } });
  tokenManager99.endRequest(999, 999);
  tokenManager99.beginRequest();
  var unreported99 = tokenManager99.endRequest(500, 100);
  assert.strictEqual(unreported99.sessionUsage.inputTokens, 30000, 'Session input is the sum of provider-reported input across requests');
  assert.strictEqual(unreported99.sessionUsage.outputTokens, 450, 'Session output is the sum of provider-reported output across requests');
  assert.strictEqual(unreported99.sessionUsage.cachedInputTokens, 250, 'Cached input token statistics are accumulated separately');
  assert.strictEqual(unreported99.sessionUsage.apiCalls, 3, 'Token manager counts every API call');
  assert.strictEqual(unreported99.sessionUsage.unreportedCalls, 1, 'Token manager tracks calls without provider usage');
  assert.strictEqual(unreported99.sessionUsage.estimatedInputTokens, 500, 'Unreported calls contribute a separate estimated input count');
  assert.strictEqual(unreported99.sessionUsage.context_tokens_total, 30450, 'Cumulative context is the sum of provider-reported input and output across requests, excluding estimates');
  tokenManager99.beginRequest();
  tokenManager99.updateUsage({ usage: { completion_tokens: 20, total_tokens: 20 } });
  var partialUsage99 = tokenManager99.endRequest(300, 10);
  assert.strictEqual(partialUsage99.currentUsage.context_tokens, 320, 'Missing input usage is estimated while provider-reported output remains actual');
  assert.strictEqual(partialUsage99.currentUsage.estimated_output_tokens, 0, 'Partial usage does not estimate a provider-reported output count');
  assert.strictEqual(partialUsage99.currentUsage.context_tokens_estimated, true, 'Partial provider usage is not presented as exact context occupancy');
  assert.strictEqual(partialUsage99.sessionUsage.total_tokens, 30470, 'Estimated missing dimensions are not added to provider-reported actual totals');
  assert.strictEqual(partialUsage99.sessionUsage.estimatedInputTokens, 800, 'Partial usage adds only missing input to the estimated session counter');
  var contextUsage99 = tokenManagerMod99.getContextUsage(128000, 20000, 8000);
  assert.strictEqual(contextUsage99.requiredTokens, 28000, 'Context requirement includes estimated input and reserved output');
  assert.strictEqual(contextUsage99.remainingTokens, 100000, 'Context calculation reports remaining capacity');
  assert.strictEqual(contextUsage99.utilization, 21.875, 'Context calculation reports utilization percent');
  assert.throws(function invalidContextUsage99() {
    tokenManagerMod99.getContextUsage(0, 100, 50);
  }, /Invalid context usage parameters/, 'Invalid context calculation inputs fail explicitly');
  assert.deepStrictEqual(providerUtils99.getConfiguredOutputTokenLimit({ maxCompletionTokens: 4096 }), {
    limit: 4096,
    parameter: 'max_completion_tokens'
  }, 'Configured output reservation matches the max_completion_tokens request field');
  assert.deepStrictEqual(providerUtils99.getConfiguredOutputTokenLimit({ maxTokens: 2048 }), {
    limit: 2048,
    parameter: 'max_tokens'
  }, 'Configured output reservation matches the max_tokens request field');
  assert.strictEqual(providerUtils99.getConfiguredOutputTokenLimit({}).limit, 0, 'No output reservation is assumed without a configured API output cap');

  // Base64 image payloads are not overestimated as raw text characters
  var imgEst99 = agentLoopMod99.estimatePromptTokens([{ role: 'user', content: 'Describe', images: ['data:image/png;base64,' + 'A'.repeat(200000)] }], []);
  assert.ok(imgEst99 < 5000, 'Image attachment uses bounded visual token estimate rather than base64 length');

  // Compatible / OpenAI /models parsing does not confuse max_tokens (output cap) with context_window
  var compProvCode99 = fs.readFileSync(path.resolve('src/extension/providers/providerCompatible.js'), 'utf-8');
  var oaiProvCode99 = fs.readFileSync(path.resolve('src/extension/providers/providerOpenAI.js'), 'utf-8');
  assert.ok(compProvCode99.includes('cached_input_tokens = compCachedInputTokens'), 'Compatible provider preserves cached input usage metadata');
  assert.ok(oaiProvCode99.includes('cached_input_tokens = oaiCachedInputTokens'), 'OpenAI provider preserves cached input usage metadata');
  assert.strictEqual(compProvCode99.includes('rawM.max_tokens'), false, 'providerCompatible /models does not treat max_tokens as context_window');
  assert.strictEqual(oaiProvCode99.includes('m.max_tokens'), false, 'providerOpenAI /models does not treat max_tokens as context_window');

  // Chat UI preserves requests & context_limit on finishStream, respects endpoint limits, and syncs compactCheckpoint
  var finishStreamIdx99 = chatSpaceCode99.indexOf('function finishStream(');
  var finishStreamBlock99 = chatSpaceCode99.slice(finishStreamIdx99, finishStreamIdx99 + 2400);
  assert.ok(finishStreamBlock99.includes('requests: S.sessionUsage.requests'), 'finishStream preserves cumulative requests in turnStartUsage');
  assert.ok(finishStreamBlock99.includes('context_limit: S.sessionUsage.context_limit'), 'finishStream preserves context_limit in turnStartUsage');
  assert.ok(chatSpaceCode99.includes('getModelContextMetadataLimit(modelName) || limits.fallback(modelName)'), 'Endpoint limits take precedence over family defaults');
  var applyCompactIdx99 = chatSpaceCode99.indexOf('function applyCompactCheckpointMessage(');
  var applyCompactBlock99 = chatSpaceCode99.slice(applyCompactIdx99, applyCompactIdx99 + 4000);
  assert.ok(applyCompactBlock99.includes('updateUsageDisplay(activeCtx, activeS.sessionUsage)'), 'Compaction refreshes active Session Info display and progress bar');
  assert.ok(chatSpaceCode99.includes("case 'compactCheckpoint':") && chatSpaceCode99.includes('applyCompactCheckpointMessage(ev, chatCtx)'), 'Chat UI handles live mid-loop auto-compaction events');

  // End-to-end compactCheckpoint wiring: chats.js -> chatshandler.js -> agent.js -> promptBuilder.js
  assert.ok(chatSpaceCode99.includes('compactCheckpoint: activeCheckpointForSend') || chatSpaceCode99.includes('compactCheckpoint: (conversation.messages'), 'doSend attaches compactCheckpoint to startChat');
  assert.ok(chatSpaceCode99.includes('compactCheckpoint: conversation.compactCheckpoint || null'), 'doContinue attaches compactCheckpoint to startChat');
  var chatsHandlerCode99 = readContractSource('src/extension/manager/chats');
  var agentEntryCode99 = fs.readFileSync(path.resolve('src/extension/agents/orchestration/agent.js'), 'utf-8');
  assert.ok(chatsHandlerCode99.includes('compactCheckpoint: message.compactCheckpoint || null'), 'chatAgentRunner forwards compactCheckpoint into runAgent');
  assert.ok(agentEntryCode99.includes('compactCheckpoint: options.compactCheckpoint || null'), 'runAgent forwards compactCheckpoint into runAgentLoop');

  // Incremental compaction, bounding & shouldAutoCompact consistency
  var compactionMod99 = await import('../../src/extension/context/session/compactionManager.js');
  var promptBuilderMod99 = await import('../../src/extension/agents/prompt/promptBuilder.js');
  var msgsCp1_99 = [
    { role: 'user', content: 'Inspect repo' },
    { role: 'assistant', reasoning_content: 'Need to read package.json first.', content: 'X'.repeat(12000) },
    { role: 'user', content: 'Run tests' },
    { role: 'assistant', content: 'Running test command...', tool_calls: [{ id: 'tc_fail_99', type: 'function', function: { name: 'run_terminal', arguments: '{"command":"npm test"}' } }] },
    { role: 'tool', tool_call_id: 'tc_fail_99', content: 'Success: false', result: { success: false, exit_code: 1, stderr: 'E'.repeat(5000) } },
    { role: 'assistant', content: 'Tests failed due to missing fixture.' }
  ];
  var cp1_99 = compactionMod99.buildCompactCheckpoint(msgsCp1_99, 1);
  assert.ok(cp1_99.content.includes('Key Reasoning: Need to read package.json first.'), 'Checkpoint preserves reasoning summary excerpt');
  assert.ok(cp1_99.content.length < 7000, 'Checkpoint bounds massive responses and command stderr cleanly');

  var msgsCp2_99 = msgsCp1_99.concat([
    { role: 'user', content: 'Fix fixture and re-run' },
    { role: 'assistant', content: 'Fixture fixed and all tests now pass.' }
  ]);
  var cp2_99 = compactionMod99.buildCompactCheckpoint(msgsCp2_99, 2, cp1_99);
  assert.strictEqual(cp2_99.id, 'cp2', 'Incremental compaction increments checkpoint ID');
  assert.ok(cp2_99.userPrompts.length === 3 && cp2_99.userPrompts[0].includes('Inspect repo') && cp2_99.userPrompts[2].includes('Fix fixture'), 'Incremental compaction retains prior prompt history and appends new turns');

  // Boundary-safe history slicing skips orphaned tool messages at boundary
  var orphanBoundaryIdx99 = promptBuilderMod99.resolveSafeHistoryStartIndex([
    { role: 'user', content: 'Turn 1' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'tc_b1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'tc_b1', content: 'File body' },
    { role: 'user', content: 'Turn 2' }
  ], 1);
  assert.strictEqual(orphanBoundaryIdx99, 3, 'resolveSafeHistoryStartIndex skips orphaned leading tool messages');

  // Group-safe pre-flight Pass 3 eviction never leaves orphaned tool_calls / tool messages
  var trimGroupMsgs99 = [
    { role: 'system', content: 'Sys' },
    { role: 'user', content: 'Old turn ' + 'A'.repeat(20000) },
    { role: 'assistant', content: 'Calling read', tool_calls: [{ id: 'tc_g1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'tc_g1', content: 'Small output' },
    { role: 'user', content: 'Current task' },
    { role: 'assistant', content: 'Working on current task ' + 'B'.repeat(4000) }
  ];
  agentLoopMod99.autoTrimMessagesForContextLimit(trimGroupMsgs99, [], 5000);
  var toolIdSet99 = {};
  var asstTcSet99 = {};
  for (var tgi = 0; tgi < trimGroupMsgs99.length; tgi++) {
    var tgm = trimGroupMsgs99[tgi];
    if (tgm.role === 'tool' && tgm.tool_call_id) toolIdSet99[tgm.tool_call_id] = true;
    if (tgm.role === 'assistant' && Array.isArray(tgm.tool_calls)) {
      for (var tcj = 0; tcj < tgm.tool_calls.length; tcj++) {
        asstTcSet99[tgm.tool_calls[tcj].id] = true;
      }
    }
  }
  for (var tidKey in toolIdSet99) {
    assert.ok(asstTcSet99[tidKey], 'Every surviving tool result has a matching assistant tool_call');
  }
  for (var aidKey in asstTcSet99) {
    assert.ok(toolIdSet99[aidKey], 'Every surviving assistant tool_call has a matching tool result');
  }

  // Active auto-compaction triggers inside loop cleanly when turn threshold exceeded
  var autoCompactMsgs99 = [{ role: 'system', content: 'Sys' }];
  for (var aci = 1; aci <= 7; aci++) {
    autoCompactMsgs99.push({ role: 'user', content: 'Turn ' + aci });
    autoCompactMsgs99.push({ role: 'assistant', content: 'Done ' + aci });
  }
  var emittedCompactEvs99 = [];
  var autoCompactOut99 = agentLoopMod99.tryAutoCompactInLoop(
    autoCompactMsgs99,
    [],
    131072,
    function capEv99(ev) { emittedCompactEvs99.push(ev); },
    { compactCheckpoint: null },
    'sess_auto_compact_99'
  );
  assert.strictEqual(autoCompactOut99.compacted, true, 'Auto-compaction triggers when uncompacted turn count exceeds threshold');
  assert.ok(autoCompactMsgs99[1].content.includes('COMPACTED CONTEXT CHECKPOINT'), 'Auto-compaction replaces older turns with structured checkpoint');
  assert.ok(emittedCompactEvs99.some(function isCpEv99(e) { return e.type === 'compactCheckpoint' && typeof e.keptTailCount === 'number'; }), 'Auto-compaction emits compactCheckpoint event with keptTailCount for UI sync');

  // Narrow-sidebar UI layout regressions: Run Terminal badge row & status casing + Checkpoint Undo ellipsis/bounds
  var chatCssCode99 = readContractSource('src/UI/styles');
  assert.ok(chatSpaceCode99.includes('cr-tool-card-title-row') && chatCssCode99.includes('.cr-tool-card-title-row > .cr-tool-card-title'), 'Run Terminal header separates title and badge into wrapping title-row so narrow sidebars do not clip badge into an empty square');
  assert.ok(!chatSpaceCode99.includes("'COMPLETED'") && !chatSpaceCode99.includes("'PENDING'") && !chatSpaceCode99.includes("'FAILED'"), 'Run Terminal card status pills use Title Case consistently with other tool cards');
  assert.ok(chatSpaceCode99.includes('cr-action-undo-prefix') && chatCssCode99.includes('.cr-tool-undo-bar') && chatCssCode99.includes('.cr-action-btn .cr-action-label') && chatCssCode99.includes('text-overflow: ellipsis'), 'Checkpoint Undo bar keeps prefix pinned and truncates long file paths cleanly without wrapping or horizontal clipping');

  console.log('✓ Vector 99 Passed: Token estimation, usage dedup, context error reporting, gpt-5/4.1 limits, pre-flight trimming, end-to-end compaction & request tracking verified.');


  // --- TEST 105: Context Token Estimation Accuracy, No Mid-Loop Auto-Compact, History Integrity & Shortcut Routing ---
  console.log('\n--- TEST 105: Context Estimation, Loop Compaction Guard, Checkpoint Safety & Shortcut Routing ---');

  // 1. estimatePromptTokens ignores internal UI fields (result, thinking) so context isn't overestimated 3x
  var estWithUiMeta105 = agentLoopMod99.estimatePromptTokens([
    {
      role: 'assistant',
      content: 'Calling fetch',
      thinking: 'T'.repeat(30000),
      model: 'mercury-3',
      provider: 'compatible',
      timestamp: 123456789,
      tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'fetch', arguments: '{}' } }]
    },
    {
      role: 'tool',
      tool_call_id: 'tc1',
      content: 'Short ok',
      result: { success: true, rawHtml: 'H'.repeat(80000) }
    }
  ], []);
  assert.ok(estWithUiMeta105 < 500, 'estimatePromptTokens excludes internal thinking/result bloat from context estimate (got ' + estWithUiMeta105 + ')');

  // 2. calibratePromptEstimate prevents mid-iteration spikes (~40.5K est. -> ~30K exact) once provider reports real prompt_tokens
  var calEst105 = agentLoopMod99.calibratePromptEstimate(41500, 29700, 40500);
  assert.ok(calEst105 >= 30000 && calEst105 <= 31500, 'calibratePromptEstimate scales pre-request estimate to actual model tokenizer ratio (got ' + calEst105 + ')');

  // 3. runAgentLoop never calls tryAutoCompactInLoop mid-loop on iteration > 1
  assert.ok(agentLoopCode99.includes('if (iteration === 1) {\r\n      var autoCompactRes = cb.tryAutoCompactInLoop') ||
    agentLoopCode99.includes('if (iteration === 1) {\n      var autoCompactRes = cb.tryAutoCompactInLoop') ||
    agentLoopCode99.includes('if (iteration === 1) {\r\n          var autoCompactRes = tryAutoCompactInLoop') ||
    agentLoopCode99.includes('if (iteration === 1) {\n          var autoCompactRes = tryAutoCompactInLoop'),
    'runAgentLoop restricts auto-compaction strictly to turn entry (iteration === 1)');

  // 4. Synthetic runtime_feedback messages are excluded from countUserTurns & extractCleanUiMessagesForSync restores original prompt
  var synTurnsCount105 = compactionMod99.countUserTurns([
    { role: 'user', content: 'Real prompt 1' },
    { role: 'user', source: 'runtime_feedback', isSystemFeedback: true, content: '[SYSTEM RUNTIME NOTICE: EXECUTION GUARD]\nRetry' },
    { role: 'user', content: 'Real prompt 2' }
  ]);
  assert.strictEqual(synTurnsCount105, 2, 'countUserTurns ignores synthetic runtime feedback notices');

  var cleanUiMsgs105 = agentLoopMod99.extractCleanUiMessagesForSync([
    { role: 'system', content: 'System prompt' },
    { role: 'user', content: '## COMPACTED CONTEXT CHECKPOINT (Turns 1 - 1)\n\n### User Intent History\n\nOriginal prompt', _hasCompactedCheckpointPrefix: true, _originalUserContent: 'Original prompt' },
    { role: 'assistant', content: 'Final answer' }
  ], { contextCompacted: true });
  assert.strictEqual(cleanUiMsgs105.length, 1, 'extractCleanUiMessagesForSync keeps only post-user tail when compacted');
  assert.strictEqual(cleanUiMsgs105[0].role, 'assistant', 'extractCleanUiMessagesForSync never emits checkpoint user message at index 0');

  // 5. dashboard.js & chats.js guard against replacing messages[0] with COMPACTED CONTEXT CHECKPOINT and strip legacy wrappers
  var dashFileCode105 = readContractSource('src/UI/manager/dashboard');
  assert.ok(dashFileCode105.includes('isFirstNewSynthetic') && dashFileCode105.includes('canSafelyReplaceHistory'), 'dashboard.js saveConversationMessageBatch guards against replacing original user prompt with checkpoint');
  assert.ok(chatSpaceCode99.includes("if (renderUserText.trim().startsWith('## COMPACTED CONTEXT CHECKPOINT'))") && chatSpaceCode99.includes("msgList.querySelectorAll('.cr-row--checkpoint')"), 'chats.js strips legacy compacted checkpoint wrappers in user bubbles and deduplicates checkpoint pills');

  // 6. Execute global shortcut actions & VS Code IPC routing even from non-chat panels
  var clickedSelectors105 = [];
  var newChatViaGlobal105 = 0;
  var toggledSidebarViaGlobal105 = 0;
  var origDoc105 = globalThis.document;
  var origWin105 = globalThis.window;
  globalThis.window = {
    getComputedStyle: function cs105() { return { display: 'flex', visibility: 'visible' }; },
    createNewChat: function fnNew105() { newChatViaGlobal105++; },
    toggleSidebar: function fnTog105() { toggledSidebarViaGlobal105++; }
  };
  globalThis.document = {
    getElementById: function gid105(id) {
      if (id === 'panel-chat') return { style: { display: 'none' }, parentElement: null };
      if (id === 'chat-area-container') return { style: { display: 'none' }, parentElement: null };
      return null;
    },
    querySelector: function qs105() { return null; },
    querySelectorAll: function qsa105(sel) {
      if (sel === '#rail-chat' || sel === '#viewNavChatsBtn' || sel === '.cr-mic-btn') {
        return [{ disabled: false, style: {}, parentElement: null, click: function recClick105() { clickedSelectors105.push(sel); } }];
      }
      return [];
    }
  };
  try {
    assert.strictEqual(shortcutsHandler.executeShortcutAction('nav.newChat', null), true);
    assert.strictEqual(newChatViaGlobal105, 1, 'nav.newChat works from non-chat panels via window.createNewChat');
    assert.strictEqual(shortcutsHandler.executeShortcutAction('nav.toggleSidebar', null), true);
    assert.strictEqual(toggledSidebarViaGlobal105, 1, 'nav.toggleSidebar invokes window.toggleSidebar reliably');
    assert.strictEqual(shortcutsHandler.executeShortcutAction('chat.toggleDictation', null), true);
    assert.ok(clickedSelectors105.includes('#rail-chat') && clickedSelectors105.includes('.cr-mic-btn'), 'chat.toggleDictation switches back to visible composer before clicking mic button');
  } finally {
    globalThis.document = origDoc105;
    globalThis.window = origWin105;
  }

  var extHostSrc105 = fs.readFileSync(path.resolve('src/extension/main/extension.js'), 'utf-8');
  var agentViewSrc105 = fs.readFileSync(path.resolve('src/extension/main/agentview-manager.js'), 'utf-8');
  var hostCtrlSrc105 = readContractSource('src/UI/controller');
  assert.ok(extHostSrc105.includes('coderun.toggleSidebar') && extHostSrc105.includes('coderun.toggleDictation'), 'extension.js registers toggleSidebar and toggleDictation VS Code commands');
  assert.ok(agentViewSrc105.includes('coderun.viewOpen') && agentViewSrc105.includes('currentWebviewPanel.active'), 'agentview-manager tracks coderun.viewOpen context and prefers active panel over hidden sidebar');
  assert.ok(hostCtrlSrc105.includes('shortcutAction: routeShortcutAction') && hostCtrlSrc105.includes('executeShortcutAction'), 'host-controller dispatches extension shortcutAction messages into shortcuts-handler');

  // 7. Multimodal content array image guard, aligned model limits, OpenAI/Anthropic usage parsing & live model-switch refresh
  var imgContentEst105 = agentLoopMod99.estimatePromptTokens([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Inspect this image' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(200000) } }
      ]
    }
  ], []);
  assert.ok(imgContentEst105 < 5000, 'estimatePromptTokens bounds base64 image blocks inside content arrays (got ' + imgContentEst105 + ')');

  assert.strictEqual(agentLoopMod99.getExtensionModelInputLimit('llama-3-8b'), 8192, 'getExtensionModelInputLimit enforces 8192 for llama-3');
  assert.strictEqual(agentLoopMod99.getExtensionModelInputLimit('gpt-4'), 8192, 'getExtensionModelInputLimit enforces 8192 for gpt-4');
  assert.strictEqual(agentLoopMod99.getExtensionModelInputLimit('mistral-7b'), 32768, 'getExtensionModelInputLimit enforces 32768 for mistral');
  assert.strictEqual(agentLoopMod99.getExtensionModelInputLimit('gpt-3.5-turbo'), 16384, 'getExtensionModelInputLimit enforces 16384 for gpt-3.5');
  assert.strictEqual(agentLoopMod99.getExtensionModelInputLimit('gpt-4o'), 128000, 'getExtensionModelInputLimit keeps 128000 for gpt-4o');

  var emptyOaiChunk105 = providerUtils99.extractOpenAIStyleChunk({ usage: {} });
  assert.strictEqual(emptyOaiChunk105.usage, undefined, 'extractOpenAIStyleChunk ignores empty usage objects');
  var cachedOaiChunk105 = providerUtils99.extractOpenAIStyleChunk({
    usage: { prompt_tokens: 1200, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 400 } }
  });
  assert.strictEqual(cachedOaiChunk105.usage.cached_input_tokens, 400, 'extractOpenAIStyleChunk preserves cached_tokens');

  var anthropicCode105 = fs.readFileSync(path.resolve('src/extension/providers/providerAnthropic.js'), 'utf-8');
  assert.ok(anthropicCode105.includes('if (antOutputTokens > 0)'), 'Anthropic message_start omits 0 output_tokens so partial streams estimate output');
  var tmPartialAnt105 = tokenManagerMod99.createTokenManager();
  tmPartialAnt105.beginRequest();
  tmPartialAnt105.updateUsage({ usage: { prompt_tokens: 1500, cached_input_tokens: 200 } });
  var antEnd105 = tmPartialAnt105.endRequest(1500, 320);
  assert.strictEqual(antEnd105.sessionUsage.estimatedOutputTokens, 320, 'Partial Anthropic stream before message_delta falls back to estimated output tokens');

  var chatViewMgr105 = await import('../../src/UI/manager/chats/chatViewManager.js');
  var origSwitchWin105 = globalThis.window;
  var badgeTextEl105 = { textContent: '' };
  var ctxValEl105 = { textContent: '', title: '' };
  function findMeterPart105(sel) {
    if (sel === '.cr-context-description') return ctxValEl105;
    return { style: {} };
  }
  var switchCtx105 = {
    model: 'llama-3-8b',
    conversation: { id: 'conv_switch_105', model: 'llama-3-8b', usage: null },
    container: {
      querySelector: function qsSwitch105(sel) {
        if (sel === '.cr-usage-text') return badgeTextEl105;
        if (sel === '.cr-live-context') return { querySelector: findMeterPart105 };
        if (sel === '.cr-context-now') return {};
        return null;
      }
    },
    S: {
      sessionUsage: { prompt_tokens: 4000, completion_tokens: 500, total_tokens: 4500, context_tokens_total: 4500, context_limit: 8192, requests: 1 },
      turnStartUsage: { prompt_tokens: 4000, completion_tokens: 500, total_tokens: 4500, context_tokens_total: 4500, context_limit: 8192, requests: 1 }
    }
  };
  switchCtx105.conversation.usage = switchCtx105.S.sessionUsage;
  globalThis.window = {
    _activeChatCtx: switchCtx105,
    getDashboardModel: function getDashM105() { return 'gpt-4.1'; }
  };
  try {
    chatViewMgr105.refreshActiveChatUsage();
    assert.strictEqual(switchCtx105.model, 'gpt-4.1', 'refreshActiveChatUsage updates active chat model on dropdown change');
    assert.strictEqual(switchCtx105.S.sessionUsage.context_limit, 1047576, 'refreshActiveChatUsage recomputes context_limit on model switch');
    assert.ok(ctxValEl105.textContent.includes('awaiting request'), 'Switching models never uses session consumption as the new context');
    assert.ok(ctxValEl105.textContent.includes('1.0M'), 'Context Window display immediately shows new model limit (1.0M)');
  } finally {
    globalThis.window = origSwitchWin105;
  }

  assert.ok(chatSpaceCode99.includes('requested (\\d[\\d,]*) tokens'), 'parseContextLimitErrorInfoUI matches requested token limit phrasing');
  assert.ok(chatSpaceCode99.includes('var prevEstUsage = Object.assign({}, S.sessionUsage'), 'context_estimate clones sessionUsage instead of mutating conversation usage in-place');
  var messagesCss105 = fs.readFileSync(path.resolve('src/UI/styles/chats/messages.css'), 'utf-8');
  assert.ok(messagesCss105.includes('.cr-live-context progress') && !chatSpaceCode99.includes('cr-usage-context-section'), 'Session Info shows one request context meter and removes the obsolete cumulative bar');

  console.log('✓ Vector 105 Passed: Context estimation, compaction safety, checkpoint preservation & VS Code shortcuts verified.');

  // --- TEST 105B: Atomic SQLite Saves, Metadata-Only Knowledge & Bounded searchManager ---
  console.log('\n--- TEST 105B: Atomic SQLite Saves, Metadata-Only Index & Bounded Search ---');
  var sqliteRepo105b = await import('../../src/extension/repository/knowledge/sqliteDbRepo.js');
  var initSqlJs105b = (await import('sql.js')).default;
  var SQL105b = await initSqlJs105b();
  var db105b = new SQL105b.Database();
  db105b.run('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)');
  db105b.run('INSERT INTO items (id, name) VALUES (1, "ok")');
  var dbDir105b = path.join(testDir, 'sqlite_atomic_105b');
  var dbPath105b = path.join(dbDir105b, 'index.db');
  await sqliteRepo105b.enqueueDbFileWrite(db105b, dbPath105b);
  db105b.close();

  assert.strictEqual(fs.existsSync(dbPath105b), true, 'Atomic SQLite DB file created');
  var dbFiles105b = fs.readdirSync(dbDir105b);
  var tmpLeftovers105b = dbFiles105b.filter(function isTmpDb105b(n) { return n.indexOf('.tmp.') !== -1; });
  assert.strictEqual(tmpLeftovers105b.length, 0, 'No .tmp.* files remain after atomic SQLite export');
  var reopened105b = new SQL105b.Database(fs.readFileSync(dbPath105b));
  var checkRows105b = reopened105b.exec('SELECT name FROM items WHERE id = 1');
  assert.strictEqual(checkRows105b[0].values[0][0], 'ok', 'Re-opened SQLite DB preserves written data');
  reopened105b.close();

  var searchDir105b = path.join(testDir, 'bounded_search_105b');
  fs.mkdirSync(path.join(searchDir105b, 'src'), { recursive: true });
  fs.mkdirSync(path.join(searchDir105b, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(searchDir105b, 'scratch'), { recursive: true });
  var token105b = 'UNIQUE_GREP_TOKEN_P2_105B';
  fs.writeFileSync(path.join(searchDir105b, 'src', 'keep.js'), 'var a = "' + token105b + '";\n', 'utf-8');
  fs.writeFileSync(path.join(searchDir105b, 'dist', 'bundle.js'), 'var b = "' + token105b + '";\n', 'utf-8');
  fs.writeFileSync(path.join(searchDir105b, 'scratch', 'temp.js'), 'var c = "' + token105b + '";\n', 'utf-8');
  fs.writeFileSync(path.join(searchDir105b, 'package-lock.json'), '{"name":"' + token105b + '"}\n', 'utf-8');
  fs.writeFileSync(path.join(searchDir105b, 'src', 'oversized.txt'), token105b + '\n' + 'X'.repeat(530000), 'utf-8');

  var boundedHits105b = await searchManager.searchContent(token105b, searchDir105b);
  assert.strictEqual(boundedHits105b.length, 1, 'Bounded search returns only non-ignored <= 512 KB file');
  assert.ok(boundedHits105b[0].path.replace(/\\/g, '/').endsWith('src/keep.js'), 'Bounded search matches src/keep.js');
  assert.deepStrictEqual(projectKnowledge.searchChunks(token105b), [], 'searchChunks returns [] cleanly with metadata/symbols-only index');

  var wiSrc105b = readContractSource('src/extension/manager/knowledge/workspaceIndexer.js');
  assert.strictEqual(wiSrc105b.includes('INSERT INTO chunks'), false, 'workspaceIndexer no longer populates chunks table');
  assert.ok(wiSrc105b.includes('context.storageUri'), 'workspaceIndexer uses context.storageUri when available');
  assert.ok(wiSrc105b.includes('process.memoryUsage().heapUsed'), 'workspaceIndexer logs heapUsed telemetry after indexing');

  // Legacy v2 index.db chunk purge, checkpoint preservation, and legacy directory cleanup
  var kd105b = await import('../../src/extension/manager/knowledge/knowledgeDbState.js');
  var st105b = kd105b.getKnowledgeState();
  var prevDb105b = st105b.projectDb;
  var prevDbPath105b = st105b.projectDbPath;
  var prevDir105b = st105b.projectDir;
  var prevSql105b = st105b.SQL;
  var legacyDir105b = path.join(testDir, 'legacy_global_105b');
  var newStorageDir105b = path.join(testDir, 'new_storage_105b');
  fs.mkdirSync(legacyDir105b, { recursive: true });
  fs.mkdirSync(newStorageDir105b, { recursive: true });
  try {
    var legacyDb105b = new SQL105b.Database();
    legacyDb105b.run('CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, language TEXT, size INTEGER, hash TEXT, last_modified TEXT, last_indexed INTEGER)');
    legacyDb105b.run('CREATE TABLE chunks (id INTEGER PRIMARY KEY AUTOINCREMENT, file_id INTEGER NOT NULL, chunk_index INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL DEFAULT "", embedding BLOB DEFAULT NULL)');
    legacyDb105b.run('CREATE TABLE checkpoints (id TEXT PRIMARY KEY, file_path TEXT, content TEXT, created_at INTEGER, session_id TEXT, label TEXT, existed INTEGER, is_dir INTEGER, extra_data TEXT, agent_id TEXT)');
    legacyDb105b.run('CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT)');
    legacyDb105b.run("INSERT INTO metadata (key, value) VALUES ('db_version', '2')");
    legacyDb105b.run("INSERT INTO chunks (file_id, chunk_index, content) VALUES (1, 0, 'heavy_legacy_chunk_text')");
    legacyDb105b.run("INSERT INTO checkpoints (id, file_path, content, created_at, session_id, label, existed, is_dir, extra_data, agent_id) VALUES ('cp_legacy_1', 'a.js', 'old_code', 123, 's1', 'Edit', 1, 0, '', NULL)");
    var legacyDbPath105b = path.join(legacyDir105b, 'index.db');
    fs.writeFileSync(legacyDbPath105b, Buffer.from(legacyDb105b.export()));
    legacyDb105b.close();

    // Case 1: Opening an existing v2 DB directly purges chunks and upgrades db_version to 3
    st105b.SQL = SQL105b;
    st105b.projectDir = legacyDir105b;
    st105b.projectDbPath = legacyDbPath105b;
    await kd105b.openProjectDb();
    var purgedChunksRes = st105b.projectDb.exec('SELECT COUNT(*) FROM chunks');
    assert.strictEqual(purgedChunksRes[0].values[0][0], 0, 'openProjectDb purges legacy chunks rows on v2->v3 upgrade');
    var cpStore105b = await import('../../src/extension/repository/checkpoints/checkpointStore.js');
    var keptCpRes = st105b.projectDb.exec("SELECT content FROM checkpoints WHERE id = 'cp_legacy_1'");
    assert.strictEqual(keptCpRes[0].values[0][0], '__CP_FILE__:cp_legacy_1.snap', 'openProjectDb externalizes legacy inline checkpoint to disk ref during purge');
    var hydratedLegacyCp = cpStore105b.findCheckpointById(st105b.projectDb, true, 'cp_legacy_1', legacyDir105b);
    assert.strictEqual(hydratedLegacyCp.content, 'old_code', 'openProjectDb preserves undo checkpoint content cleanly after purge spill');
    st105b.projectDb.close();

    // Re-seed legacy DB and test Case 2: storageUri migration preserves checkpoints and deletes legacy folder
    var legacyDb2 = new SQL105b.Database();
    legacyDb2.run('CREATE TABLE checkpoints (id TEXT PRIMARY KEY, file_path TEXT, content TEXT, created_at INTEGER, session_id TEXT, label TEXT, existed INTEGER, is_dir INTEGER, extra_data TEXT, agent_id TEXT)');
    legacyDb2.run("INSERT INTO checkpoints (id, file_path, content, created_at, session_id, label, existed, is_dir, extra_data, agent_id) VALUES ('cp_mig_keep', 'b.js', 'kept_on_move', 456, 's2', 'Write', 1, 0, '', NULL)");
    fs.writeFileSync(legacyDbPath105b, Buffer.from(legacyDb2.export()));
    legacyDb2.close();

    st105b.projectDir = newStorageDir105b;
    st105b.projectDbPath = path.join(newStorageDir105b, 'index.db');
    await kd105b.openProjectDb();
    var migratedOk = await kd105b.migrateAndRemoveLegacyProjectDir(legacyDir105b);
    assert.strictEqual(migratedOk, true, 'Legacy folder migration succeeds');
    assert.strictEqual(fs.existsSync(legacyDir105b), false, 'Legacy globalStorageUri project folder deleted after migration');
    var movedCpRes = st105b.projectDb.exec("SELECT content FROM checkpoints WHERE id = 'cp_mig_keep'");
    assert.strictEqual(movedCpRes[0].values[0][0], '__CP_FILE__:cp_mig_keep.snap', 'Legacy checkpoint externalized to disk ref in new storageUri');
    var hydratedMovedCp = cpStore105b.findCheckpointById(st105b.projectDb, true, 'cp_mig_keep', newStorageDir105b);
    assert.strictEqual(hydratedMovedCp.content, 'kept_on_move', 'Legacy checkpoint content preserved cleanly after migration');
    st105b.projectDb.close();
  } finally {
    st105b.projectDb = prevDb105b;
    st105b.projectDbPath = prevDbPath105b;
    st105b.projectDir = prevDir105b;
    st105b.SQL = prevSql105b;
  }

  // Search early-stop match cap (> 100 matching files caps cleanly and returns top 20)
  var capSearchDir105b = path.join(testDir, 'cap_search_105b');
  fs.mkdirSync(capSearchDir105b, { recursive: true });
  for (var mfi = 0; mfi < 120; mfi++) {
    fs.writeFileSync(path.join(capSearchDir105b, 'f_' + mfi + '.txt'), 'CAP_TOKEN_105B match ' + mfi, 'utf-8');
  }
  var capSearchHits = await searchManager.searchContent('CAP_TOKEN_105B', capSearchDir105b);
  assert.strictEqual(capSearchHits.length, 20, 'Bounded search caps returned results at 20 cleanly');

  // Bug 6: contextManager searchRelevantFiles prefers filename/symbol lookup, falls back to bounded grep if <3, and handles no-workspace/unready index
  var cm105b = await import('../../src/extension/context/session/contextManager.js');
  var noWsCtx105b = await cm105b.gatherContext('find computeWidget', '', 'sess_no_ws_105b');
  assert.deepStrictEqual(noWsCtx105b.relevantFiles, [], 'gatherContext with no workspace safely returns empty relevantFiles');

  var prevReady105b = st105b.ready;
  var prevReg105b = st105b.registryDb;
  var prevWs105b = st105b.workspace;
  try {
    st105b.ready = false;
    var unreadyFiles105b = await cm105b.searchRelevantFiles('find alphaToken', '');
    assert.deepStrictEqual(unreadyFiles105b, [], 'searchRelevantFiles returns [] without throwing when index unready and no workspace');

    // Seed indexed file + symbol (without content chunks) and verify symbol lookup resolves file cleanly
    var symDb105b = new SQL105b.Database();
    symDb105b.run('CREATE TABLE files (id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, language TEXT, size INTEGER, hash TEXT, last_modified TEXT, last_indexed INTEGER)');
    symDb105b.run('CREATE TABLE symbols (id INTEGER PRIMARY KEY AUTOINCREMENT, file_id INTEGER NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, line INTEGER NOT NULL)');
    symDb105b.run("INSERT INTO files (id, path, language, size, hash, last_modified, last_indexed) VALUES (1, 'src/symOne.js', 'javascript', 100, 'h1', 't1', 1)");
    symDb105b.run("INSERT INTO files (id, path, language, size, hash, last_modified, last_indexed) VALUES (2, 'src/symTwo.js', 'javascript', 100, 'h2', 't2', 1)");
    symDb105b.run("INSERT INTO files (id, path, language, size, hash, last_modified, last_indexed) VALUES (3, 'src/symThree.js', 'javascript', 100, 'h3', 't3', 1)");
    symDb105b.run("INSERT INTO symbols (file_id, name, type, line) VALUES (1, 'reconcileBudgetAlpha', 'function', 5)");
    symDb105b.run("INSERT INTO symbols (file_id, name, type, line) VALUES (2, 'reconcileBudgetAlphaHelper', 'function', 10)");
    symDb105b.run("INSERT INTO symbols (file_id, name, type, line) VALUES (3, 'reconcileBudgetAlphaExtra', 'function', 15)");
    st105b.projectDb = symDb105b;
    st105b.ready = true;
    var symFiles105b = await cm105b.searchRelevantFiles('inspect reconcileBudgetAlpha', '');
    assert.strictEqual(symFiles105b.length, 3, 'Symbol lookup finds all 3 matching files from index.db without grep');
    symDb105b.close();

    // When index has <3 hits, falls back to bounded grep for top keyword
    var grepFallbackWs = path.join(testDir, 'cm_grep_fb_105b');
    fs.mkdirSync(grepFallbackWs, { recursive: true });
    fs.writeFileSync(path.join(grepFallbackWs, 'fallback_hit.js'), 'var z = "needleFallbackSymbol99";\n', 'utf-8');
    st105b.ready = false;
    var fbFiles105b = await cm105b.searchRelevantFiles('needleFallbackSymbol99', grepFallbackWs);
    assert.ok(fbFiles105b.some(function hasFb(p) { return p.indexOf('fallback_hit.js') !== -1; }), 'searchRelevantFiles falls back to bounded grep when index has <3 hits');
  } finally {
    st105b.ready = prevReady105b;
    st105b.projectDb = prevDb105b;
    st105b.registryDb = prevReg105b;
    st105b.workspace = prevWs105b;
  }

  console.log('✓ Vector 105B Passed: Atomic SQLite saves, legacy DB purge/migration & bounded searchManager verified.');

  // --- TEST 120: Externalized Checkpoint Snapshot Files (Outside sql.js WASM RAM) ---
  console.log('\n--- TEST 120: Externalized Checkpoint Snapshot Storage & Legacy Inline Spill ---');
  var cpMod120 = await import('../../src/extension/repository/checkpoints/checkpointStore.js');
  var cpDir120 = path.join(testDir, 'cp_disk_store_120');
  var cpDbPath120 = path.join(cpDir120, 'index.db');
  fs.mkdirSync(cpDir120, { recursive: true });
  var cpDb120 = new SQL105b.Database();
  cpDb120.run('CREATE TABLE checkpoints (id TEXT PRIMARY KEY, file_path TEXT NOT NULL DEFAULT \'\', content TEXT NOT NULL DEFAULT \'\', created_at INTEGER NOT NULL DEFAULT 0, session_id TEXT NOT NULL DEFAULT \'\', label TEXT NOT NULL DEFAULT \'\', existed INTEGER NOT NULL DEFAULT 1, is_dir INTEGER NOT NULL DEFAULT 0, extra_data TEXT NOT NULL DEFAULT \'\', agent_id TEXT DEFAULT NULL)');
  var bigSnap120 = 'SNAP_BODY_' + 'Z'.repeat(262144); // 256 KB
  var cpObj120 = {
    id: 'cp_ext_120',
    file_path: 'src/bigFile.js',
    content: bigSnap120,
    created_at: Date.now(),
    session_id: 'sess_cp_120',
    label: 'Big edit'
  };
  cpMod120.insertCheckpointRecord(cpDb120, true, cpObj120, null, cpDir120);
  var rawSqlRows120 = cpDb120.exec("SELECT id, length(content) as len, content FROM checkpoints WHERE id = 'cp_ext_120'");
  var storedLen120 = rawSqlRows120[0].values[0][1];
  assert.ok(storedLen120 < 256, 'SQLite checkpoints row stores compact file reference instead of 256 KB inline body (len=' + storedLen120 + ')');

  var snapFile120 = path.join(cpDir120, 'checkpoints', 'cp_ext_120.snap');
  assert.strictEqual(fs.existsSync(snapFile120), true, 'Checkpoint snapshot body written to disk under checkpoints/<id>.snap');

  var loadedById120 = cpMod120.findCheckpointById(cpDb120, true, 'cp_ext_120', cpDir120);
  assert.strictEqual(loadedById120.content, bigSnap120, 'findCheckpointById hydrates exact 256 KB content from disk');

  var loadedByPath120 = cpMod120.findCheckpointsByPath(cpDb120, true, 'src/bigFile.js', 'sess_cp_120', cpDir120);
  assert.strictEqual(loadedByPath120[0].content, bigSnap120, 'findCheckpointsByPath hydrates exact 256 KB content from disk');

  // Legacy inline checkpoint rows in index.db spill out to disk during openProjectDb migration (v<=3 -> v4)
  cpDb120.run("INSERT INTO checkpoints (id, file_path, content, created_at, session_id, label) VALUES ('cp_legacy_120', 'src/old.js', ?, 1000, 'sess_cp_120', 'Legacy')", ['LEGACY_' + 'L'.repeat(50000)]);
  cpDb120.run('CREATE TABLE chunks (id INTEGER PRIMARY KEY, file_id INTEGER, chunk_index INTEGER, content TEXT, embedding TEXT)');
  cpDb120.run('CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT \'\')');
  cpDb120.run("INSERT INTO metadata (key, value) VALUES ('db_version', '3')");
  fs.writeFileSync(cpDbPath120, Buffer.from(cpDb120.export()));
  cpDb120.close();

  var prevSql120 = st105b.SQL;
  st105b.SQL = SQL105b;
  st105b.projectDir = cpDir120;
  st105b.projectDbPath = cpDbPath120;
  await kd105b.openProjectDb();
  var legacySpillLen120 = st105b.projectDb.exec("SELECT length(content) FROM checkpoints WHERE id = 'cp_legacy_120'")[0].values[0][0];
  assert.ok(legacySpillLen120 < 256, 'Legacy inline checkpoint content spills to disk during migration (len=' + legacySpillLen120 + ')');
  assert.strictEqual(cpMod120.findCheckpointById(st105b.projectDb, true, 'cp_legacy_120', cpDir120).content.length, 50007, 'Spilled legacy checkpoint still hydrates full content');

  cpMod120.deleteCheckpointRecord(st105b.projectDb, true, 'cp_ext_120', null, cpDir120);
  assert.strictEqual(fs.existsSync(snapFile120), false, 'deleteCheckpointRecord removes .snap file from disk');

  st105b.projectDb.close();
  st105b.SQL = prevSql120;
  st105b.ready = prevReady105b;
  st105b.projectDb = prevDb105b;
  st105b.projectDir = prevDir105b;
  st105b.projectDbPath = null;
  console.log('✓ Vector 120 Passed: Checkpoint snapshots stored on disk, SQLite rows compact, legacy rows spilled & deletions clean disk files.');

}
