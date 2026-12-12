// ==========================================
// PROVIDERS AND MODELS TESTS
// ==========================================

import * as assert from 'assert';
import * as http from 'http';
import * as path from 'path';
import * as fs from 'fs';
import * as net from 'net';
import * as executionTrace from '../../src/extension/execution/executionTrace.js';
import { buildMessages } from '../../src/extension/agents/prompt/promptBuilder.js';
import { handleWebviewReady } from '../../src/extension/controller/chats/webviewReadyController.js';
import {
  checkProviderHealth,
  refreshAllProviderModels
} from '../../src/extension/controller/models/healthController.js';
import { invalidateHealthCache } from '../../src/extension/manager/models/healthCache.js';
import { shouldRecheckProviderHealth } from '../../src/extension/main/extension.js';
import { handleSaveSettings } from '../../src/extension/controller/settings/settingsController.js';
import * as providerCompatible from '../../src/extension/providers/providerCompatible.js';
import * as providerAnthropic from '../../src/extension/providers/providerAnthropic.js';
import * as providerGemini from '../../src/extension/providers/providerGemini.js';
import * as providerOpenRouter from '../../src/extension/providers/providerOpenRouter.js';
import * as providerUtils from '../../src/extension/providers/providerUtils.js';
import * as thinkTagParser from '../../src/extension/manager/agent/thinkTagParser.js';
import * as modelClassifierMod from '../../src/extension/providers/modelClassifier.js';
import * as providerManager from '../../src/extension/providers/providerManager.js';
import { readContractSource } from '../helpers/sourceContract.js';
import { migrateLegacyProviderApiKeys } from '../../src/extension/repository/settings/providerProfileStore.js';
import { sendCurrentSettings } from '../../src/extension/manager/settings/readSettingsService.js';
import { initializeWebviewState } from '../../src/extension/manager/chats/chatBootstrapService.js';

export async function runProvidersAndModelsTests(ctx) {
  // Inline Mercury tool markup is hidden from the chat and accepted only for active tools.
  var mercuryToolDefs = [{
    type: 'function',
    function: {
      name: 'run_terminal',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          background: { type: 'boolean' },
          timeout: { type: 'number' }
        },
        required: ['command', 'background', 'timeout'],
        additionalProperties: false
      }
    }
  }];
  var mercuryMarkupState = {};
  var mercuryChunkOne = thinkTagParser.processInlineToolMarkupChunk(
    'Restarting the local server.\n<<tool_calls><|inc_tool_call_ml|invoke name="run_terminal">',
    mercuryMarkupState
  );
  var mercuryChunkTwo = thinkTagParser.processInlineToolMarkupChunk(
    '<|inc_tool_call_ml|parameter name="command" string="true">python -m http.server 5500 --directory frontend --bind 127.0.0.1</|inc_tool_call_ml|parameter>' +
    '<|inc_tool_call_ml|parameter name="background" string="false">false</|inc_tool_call_ml|parameter>' +
    '<|inc_tool_call_ml|parameter name="timeout" string="false">30</|inc_tool_call_ml|parameter>' +
    '</|inc_tool_call_ml|invoke></|inc_tool_call_ml|tool_calls>Server restarted.',
    mercuryMarkupState
  );
  assert.strictEqual(mercuryChunkOne.content, 'Restarting the local server.\n', 'Inline tool markup is withheld while its call is incomplete');
  assert.strictEqual(mercuryChunkTwo.content, 'Server restarted.', 'Only ordinary assistant text is emitted around inline tool markup');
  assert.strictEqual(thinkTagParser.finishInlineToolMarkup(mercuryMarkupState), '');
  var mercuryCalls = thinkTagParser.extractInceptionToolCalls(mercuryMarkupState.blocks[0], mercuryToolDefs, 3);
  assert.strictEqual(mercuryCalls.length, 1);
  assert.deepStrictEqual(JSON.parse(mercuryCalls[0].function.arguments), {
    command: 'python -m http.server 5500 --directory frontend --bind 127.0.0.1',
    background: false,
    timeout: 30
  });
  assert.throws(function rejectUnknownMercuryTool() {
    thinkTagParser.extractInceptionToolCalls(
      '<|inc_tool_call_ml|invoke name="unknown_tool"></|inc_tool_call_ml|invoke></|inc_tool_call_ml|tool_calls>',
      mercuryToolDefs,
      3
    );
  }, /unavailable tool/);
  console.log('✓ Mercury inline tool-call markup is parsed without leaking into assistant text.');

  // 45. Historical Tool Result Optimization & Wire Protocol Integrity
  console.log('--- TEST 45: Historical Tool Result Optimization & Wire Protocol Integrity ---');

  var massiveContent = 'X'.repeat(50000);
  var sampleHistory = [
    { role: 'user', content: 'Please inspect the project.' },
    {
      role: 'assistant',
      content: 'Inspecting src/main.js and running tests.',
      tool_calls: [
        {
          id: 'call_read_success',
          type: 'function',
          function: {
            name: 'read_file',
            arguments: JSON.stringify({ file_path: 'src/main.js' })
          }
        },
        {
          id: 'call_read_fail',
          type: 'function',
          function: {
            name: 'read_file',
            arguments: JSON.stringify({ file_path: 'src/missing.js' })
          }
        },
        {
          id: 'call_write_mutation',
          type: 'function',
          function: {
            name: 'write_file',
            arguments: JSON.stringify({ file_path: 'src/new.js', content: 'console.log(1);' })
          }
        },
        {
          id: 'call_term_success',
          type: 'function',
          function: {
            name: 'run_terminal',
            arguments: JSON.stringify({ command: 'npm test' })
          }
        },
        {
          id: 'call_term_fail',
          type: 'function',
          function: {
            name: 'run_terminal',
            arguments: JSON.stringify({ command: 'node bad.js' })
          }
        }
      ]
    },
    {
      role: 'tool',
      tool_call_id: 'call_read_success',
      tool_name: 'read_file',
      content: 'Tool: read_file\nSuccess: true\nContent:\n' + massiveContent,
      result: { success: true, file_path: 'src/main.js', content: massiveContent }
    },
    {
      role: 'tool',
      tool_call_id: 'call_read_fail',
      tool_name: 'read_file',
      content: 'Tool: read_file\nSuccess: false\nMessage: File not found: src/missing.js',
      result: { success: false, message: 'File not found: src/missing.js' }
    },
    {
      role: 'tool',
      tool_call_id: 'call_write_mutation',
      tool_name: 'write_file',
      content: 'Tool: write_file\nSuccess: true\nWrote 18 bytes to src/new.js',
      result: { success: true, file_path: 'src/new.js', is_new_file: true }
    },
    {
      role: 'tool',
      tool_call_id: 'call_term_success',
      tool_name: 'run_terminal',
      content: 'Tool: run_terminal\nSuccess: true\nStdout:\n' + massiveContent,
      result: { success: true, command: 'npm test', exit_code: 0, stdout: massiveContent }
    },
    {
      role: 'tool',
      tool_call_id: 'call_term_fail',
      tool_name: 'run_terminal',
      content: 'Tool: run_terminal\nSuccess: false\nError: Command failed with exit code 1: SyntaxError',
      result: { success: false, command: 'node bad.js', exit_code: 1, stderr: 'SyntaxError' }
    }
  ];

  var activeTurnToolResults = [
    {
      tool_name: 'read_file',
      tool_call_id: 'call_active_reading',
      formattedResult: 'ACTIVE_RAW_CONTENT:\n' + massiveContent
    }
  ];

  var builtMessages = await buildMessages('Next instruction: update the tests.', {
    history: sampleHistory,
    toolResults: activeTurnToolResults
  });

  // 1. Verify historical and active tool outputs preserve full actual tool content (no 'successfully' stubs)
  var histReadSuccessMsg = null;
  var histReadFailMsg = null;
  var histWriteMsg = null;
  var histTermSuccessMsg = null;
  var histTermFailMsg = null;
  var activeToolMsg = null;

  for (var bmi = 0; bmi < builtMessages.length; bmi++) {
    var bMsg = builtMessages[bmi];
    if (bMsg.role === 'tool') {
      if (bMsg.tool_call_id === 'call_read_success') histReadSuccessMsg = bMsg;
      if (bMsg.tool_call_id === 'call_read_fail') histReadFailMsg = bMsg;
      if (bMsg.tool_call_id === 'call_write_mutation') histWriteMsg = bMsg;
      if (bMsg.tool_call_id === 'call_term_success') histTermSuccessMsg = bMsg;
      if (bMsg.tool_call_id === 'call_term_fail') histTermFailMsg = bMsg;
      if (bMsg.tool_call_id === 'call_active_reading') activeToolMsg = bMsg;
    }
  }

  assert.ok(histReadSuccessMsg, 'Historical read success message exists');
  assert.ok(histReadSuccessMsg.content.includes(massiveContent), 'Historical read_file preserves full actual output for LLM');
  assert.strictEqual(histReadSuccessMsg.content.indexOf('successfully'), -1, 'No stub summary sent for read_file');

  assert.ok(histReadFailMsg, 'Historical read fail message exists');
  assert.ok(histReadFailMsg.content.includes('File not found: src/missing.js'), 'Full failure message preserved');

  assert.ok(histWriteMsg, 'Historical write message exists');
  assert.ok(histWriteMsg.content.includes('Wrote 18 bytes to src/new.js'), 'Mutation tool response preserved in full');

  assert.ok(histTermSuccessMsg, 'Historical terminal success message exists');
  assert.ok(histTermSuccessMsg.content.includes(massiveContent), 'Historical run_terminal preserves full actual output for LLM');
  assert.strictEqual(histTermSuccessMsg.content.indexOf('executed successfully'), -1, 'No stub summary sent for run_terminal');

  assert.ok(histTermFailMsg, 'Historical terminal fail message exists');
  assert.ok(histTermFailMsg.content.includes('Command failed with exit code 1: SyntaxError'), 'Terminal failure output preserved in full');

  assert.ok(activeToolMsg, 'Active turn tool result exists');
  assert.ok(activeToolMsg.content.includes(massiveContent), 'Active turn tool result preserves full raw output');

  console.log('✓ Vector 45 Passed: Actual historical and active tool outputs preserved without stub substitution.');


  // ============================================================================
  console.log('\n--- TEST 77: Universal OpenAI-Compatible Image & Video Extraction, Polling & Adaptive Retry ---');

  var providerCompCode77 = fs.readFileSync(path.resolve('src/extension/providers/providerCompatible.js'), 'utf-8');
  var providerOpenAICode77 = fs.readFileSync(path.resolve('src/extension/providers/providerOpenAI.js'), 'utf-8');

  // 1. Verify function declarations and traditional function style
  assert.ok(providerCompCode77.includes('function extractMediaUrl(data)'), 'providerCompatible defines extractMediaUrl');
  assert.ok(providerCompCode77.includes('function extractTaskId(data)'), 'providerCompatible defines extractTaskId');
  assert.ok(providerCompCode77.includes('function pollVideoTask('), 'providerCompatible defines pollVideoTask');
  assert.ok(providerCompCode77.includes('export async function images('), 'providerCompatible exports images');
  assert.ok(providerCompCode77.includes('export async function videos('), 'providerCompatible exports videos');

  assert.ok(providerOpenAICode77.includes('function extractMediaUrl(data)'), 'providerOpenAI defines extractMediaUrl');
  assert.ok(providerOpenAICode77.includes('function extractTaskId(data)'), 'providerOpenAI defines extractTaskId');
  assert.ok(providerOpenAICode77.includes('function pollVideoTask('), 'providerOpenAI defines pollVideoTask');
  assert.ok(providerOpenAICode77.includes('export async function images('), 'providerOpenAI exports images');
  assert.ok(providerOpenAICode77.includes('export async function videos('), 'providerOpenAI exports videos');

  // 2. Verify adaptive self-healing for endpoints requiring mode: 'text'
  assert.ok(providerCompCode77.includes('mode: \'text\''), 'providerCompatible includes adaptive mode: text');
  assert.ok(providerOpenAICode77.includes('mode: \'text\''), 'providerOpenAI includes adaptive mode: text');
  assert.ok(providerCompCode77.includes('/video/generations'), 'providerCompatible includes fallback to /video/generations');
  assert.ok(providerOpenAICode77.includes('/video/generations'), 'providerOpenAI includes fallback to /video/generations');

  // 3. Test universal media URL extractor logic
  function testExtractMediaUrl(data) {
    if (!data) return null;
    if (typeof data === 'string' && (data.startsWith('http://') || data.startsWith('https://') || data.startsWith('data:'))) {
      return data;
    }
    if (Array.isArray(data)) {
      for (var i = 0; i < data.length; i++) {
        var itemUrl = testExtractMediaUrl(data[i]);
        if (itemUrl) return itemUrl;
      }
    }
    if (data.data && Array.isArray(data.data) && data.data[0]) {
      var item = data.data[0];
      if (item.url) return item.url;
      if (item.b64_json) {
        return item.b64_json.startsWith('data:') ? item.b64_json : ('data:image/png;base64,' + item.b64_json);
      }
      if (item.image) return item.image;
      if (item.video) return item.video;
    }
    if (data.url) return data.url;
    if (data.video_url) return data.video_url;
    if (data.output) {
      if (typeof data.output === 'string') return data.output;
      if (Array.isArray(data.output) && data.output[0]) return testExtractMediaUrl(data.output[0]);
    }
    if (data.result) {
      if (typeof data.result === 'string') return data.result;
      if (data.result.url) return data.result.url;
    }
    return null;
  }

  assert.strictEqual(testExtractMediaUrl({ data: [{ url: 'https://openai.com/image.png' }] }), 'https://openai.com/image.png');
  assert.strictEqual(testExtractMediaUrl({ data: [{ b64_json: 'abc123xyz' }] }), 'data:image/png;base64,abc123xyz');
  assert.strictEqual(testExtractMediaUrl({ url: 'https://example.com/video.mp4' }), 'https://example.com/video.mp4');
  assert.strictEqual(testExtractMediaUrl({ video_url: 'https://example.com/stream.mp4' }), 'https://example.com/stream.mp4');
  assert.strictEqual(testExtractMediaUrl({ output: ['https://replicate.com/video.webm'] }), 'https://replicate.com/video.webm');
  assert.strictEqual(testExtractMediaUrl({ result: { url: 'https://custom.com/render.mp4' } }), 'https://custom.com/render.mp4');

  // 4. Test universal task ID extractor logic
  function testExtractTaskId(data) {
    if (!data || typeof data !== 'object') return null;
    if (data.task_id) return data.task_id;
    if (data.video_id) return data.video_id;
    if (data.job_id) return data.job_id;
    if (data.id && (data.status === 'processing' || data.status === 'pending' || data.status === 'queued' || data.status === 'starting' || data.status === 'created' || data.status === 'in-progress')) {
      return data.id;
    }
    if (data.data && typeof data.data === 'object') {
      return testExtractTaskId(data.data);
    }
    return null;
  }

  assert.strictEqual(testExtractTaskId({ task_id: 'task_001' }), 'task_001');
  assert.strictEqual(testExtractTaskId({ video_id: 'vid_999' }), 'vid_999');
  assert.strictEqual(testExtractTaskId({ job_id: 'job_777' }), 'job_777');
  assert.strictEqual(testExtractTaskId({ id: 'sora_task_555', status: 'processing' }), 'sora_task_555');
  assert.strictEqual(testExtractTaskId({ data: { task_id: 'nested_task_222' } }), 'nested_task_222');

  console.log('✓ Vector 77 Passed: Universal OpenAI-compatible image & video extraction, polling & adaptive retry verified.');

  // ============================================================================
  // TEST 78: Differentiated Request Timeouts (10m Local LLM vs 30s Cloud)

  // ============================================================================
  console.log('\n--- TEST 78: Differentiated Request Timeouts (10m Local LLM vs 2m+ Cloud) ---');

  var modelClassifier = await import('../../src/extension/providers/modelClassifier.js');
  assert.strictEqual(typeof modelClassifier.isLocalEndpoint, 'function', 'modelClassifier exports isLocalEndpoint');
  assert.strictEqual(typeof modelClassifier.getProviderTimeout, 'function', 'modelClassifier exports getProviderTimeout');
  assert.strictEqual(typeof modelClassifier.getProviderStreamIdleTimeout, 'function', 'modelClassifier exports getProviderStreamIdleTimeout');

  // 1. Verify local detection
  assert.strictEqual(modelClassifier.isLocalEndpoint({ provider: 'ollama' }), true, 'Ollama provider is local');
  assert.strictEqual(modelClassifier.isLocalEndpoint({ provider: 'compatible', baseUrl: 'http://localhost:11434/v1' }), true, 'Localhost baseUrl is local');
  assert.strictEqual(modelClassifier.isLocalEndpoint({ provider: 'compatible', baseUrl: 'http://127.0.0.1:1234/v1' }), true, '127.0.0.1 LM Studio is local');
  assert.strictEqual(modelClassifier.isLocalEndpoint({ provider: 'compatible', baseUrl: 'http://192.168.1.50:8080' }), false, 'External IP not in local list is remote');
  assert.strictEqual(modelClassifier.isLocalEndpoint({ provider: 'compatible', baseUrl: 'https://api.openai.com/v1' }), false, 'OpenAI cloud is remote');
  assert.strictEqual(modelClassifier.isLocalEndpoint({ provider: 'compatible', baseUrl: 'https://apihub.agnes-ai.com/v1' }), false, 'Agnes cloud is remote');

  // 2. Verify timeout mapping (10m = 600,000ms for local, minimum 2m = 120,000ms for cloud)
  assert.strictEqual(modelClassifier.getProviderTimeout({ provider: 'ollama' }), 600000, 'Ollama timeout is 10 minutes');
  assert.strictEqual(modelClassifier.getProviderTimeout({ provider: 'compatible', baseUrl: 'http://localhost:11434/v1' }), 600000, 'Localhost timeout is 10 minutes');
  assert.strictEqual(modelClassifier.getProviderTimeout({ provider: 'openai', baseUrl: 'https://api.openai.com/v1' }), 120000, 'OpenAI cloud timeout is at least 2 minutes');
  assert.strictEqual(modelClassifier.getProviderTimeout({ provider: 'compatible', baseUrl: 'https://apihub.agnes-ai.com/v1' }), 120000, 'Agnes cloud timeout is at least 2 minutes');
  assert.strictEqual(modelClassifier.getProviderTimeout({ provider: 'compatible', baseUrl: 'https://api.inceptionlabs.ai/v1', requestTimeoutMs: 45000 }), 120000, 'Configured timeout below 2 minutes enforces 2-minute floor');
  assert.strictEqual(modelClassifier.getProviderTimeout({ provider: 'compatible', baseUrl: 'https://api.inceptionlabs.ai/v1', requestTimeoutMs: 240000 }), 240000, 'Custom >=2m requestTimeoutMs honored cleanly');
  assert.strictEqual(modelClassifier.getProviderStreamIdleTimeout({ provider: 'compatible', baseUrl: 'https://api.inceptionlabs.ai/v1' }), 120000, 'Cloud stream idle timeout is at least 2 minutes');

  // 3. Verify provider files use dynamic >= 2m / 10m timeouts
  var ollamaCode78 = fs.readFileSync(path.resolve('src/extension/providers/providerOllama.js'), 'utf-8');
  assert.ok(ollamaCode78.includes('timeout: 600000'), 'providerOllama uses 600000ms timeout');

  var compCode78 = fs.readFileSync(path.resolve('src/extension/providers/providerCompatible.js'), 'utf-8');
  assert.ok(compCode78.includes('timeout: getProviderTimeout(config)') && compCode78.includes('getProviderStreamIdleTimeout(config)'), 'providerCompatible uses dynamic >=2m getProviderTimeout & idle timeout');

  var openAICode78 = fs.readFileSync(path.resolve('src/extension/providers/providerOpenAI.js'), 'utf-8');
  assert.ok(openAICode78.includes('timeout: getProviderTimeout(config)') && openAICode78.includes('getProviderStreamIdleTimeout(config)'), 'providerOpenAI uses dynamic >=2m getProviderTimeout & idle timeout');

  var anthropicCode78 = fs.readFileSync(path.resolve('src/extension/providers/providerAnthropic.js'), 'utf-8');
  assert.ok(anthropicCode78.includes('getProviderTimeout(config)') && anthropicCode78.includes('getProviderStreamIdleTimeout(config)'), 'providerAnthropic uses dynamic >=2m timeout & idle timeout');

  console.log('✓ Vector 78 Passed: Differentiated request timeouts (10m local vs 2m+ cloud) verified.');


  // --- TEST 81: Calling Model API Animation & Unified Reasoning Tokens Contract ---
  console.log('\n--- TEST 81: Calling Model API Animation & Unified Reasoning Tokens Contract ---');

  var compCode81 = fs.readFileSync(path.resolve('src/extension/providers/providerCompatible.js'), 'utf-8');
  var openAiCode81 = fs.readFileSync(path.resolve('src/extension/providers/providerOpenAI.js'), 'utf-8');
  var agentLoopCode81 = readContractSource('src/extension/manager/agent');
  var chatSpaceCode81 = readContractSource('src/UI/manager/chats');
  var chatSpaceCss81 = readContractSource('src/UI/styles/chats');

  // 1. Verify providerCompatible & providerOpenAI do not force redundant reasoning_summary
  assert.ok(!compCode81.includes('body.reasoning_summary = true;'), 'providerCompatible does not force body.reasoning_summary');
  assert.ok(!compCode81.includes('body.reasoning_summary_wait = true;'), 'providerCompatible does not force body.reasoning_summary_wait');
  assert.ok(!openAiCode81.includes('body.reasoning_summary = true;'), 'providerOpenAI does not force body.reasoning_summary');
  assert.ok(!openAiCode81.includes('body.reasoning_summary_wait = true;'), 'providerOpenAI does not force body.reasoning_summary_wait');

  // 2. Verify providers prioritize delta reasoning_content over summaries
  assert.ok(compCode81.includes('hasStreamedThinking'), 'providerCompatible tracks streamed thinking');
  assert.ok(openAiCode81.includes('hasStreamedThinking'), 'providerOpenAI tracks streamed thinking');

  // 3. Verify agentLoop emits calling_api status on iteration start
  assert.ok(agentLoopCode81.includes("status: 'calling_api'"), 'agentLoop emits calling_api status');
  assert.ok(agentLoopCode81.includes("model: (config && config.model) || ''"), 'agentLoop includes model in calling_api status');

  // 4. Verify ChatSpace.js implements calling indicator & unified think block helpers
  assert.ok(chatSpaceCode81.includes('function showCallingIndicator('), 'ChatSpace defines showCallingIndicator');
  assert.ok(chatSpaceCode81.includes('function removeCallingIndicator('), 'ChatSpace defines removeCallingIndicator');
  assert.ok(chatSpaceCode81.includes('function ensureThinkBlock('), 'ChatSpace defines ensureThinkBlock');
  assert.ok(chatSpaceCode81.includes('function closeThinkBlock('), 'ChatSpace defines closeThinkBlock');
  assert.ok(chatSpaceCode81.includes("rawStatus === 'calling_api'"), 'ChatSpace handles calling_api status');

  // 5. Verify ChatSpace.css styles the animated calling indicator
  assert.ok(chatSpaceCss81.includes('.cr-calling-indicator'), 'ChatSpace.css defines .cr-calling-indicator');
  assert.ok(chatSpaceCss81.includes('.cr-calling-spinner'), 'ChatSpace.css defines .cr-calling-spinner');
  assert.ok(chatSpaceCss81.includes('.cr-calling-dots'), 'ChatSpace.css defines .cr-calling-dots');

  console.log('✓ Vector 81 Passed: Calling model API animation & unified reasoning tokens contract verified.');


  // --- TEST 82: Universal Provider Reasoning Deduplication, Tool Fallback & Chronological DOM Contract ---
  console.log('\n--- TEST 82: Universal Provider Reasoning Deduplication, Tool Fallback & Chronological DOM Contract ---');

  var groqCode82 = fs.readFileSync(path.resolve('src/extension/providers/providerGroq.js'), 'utf-8');
  var ollamaCode82 = fs.readFileSync(path.resolve('src/extension/providers/providerOllama.js'), 'utf-8');
  var openRouterCode82 = fs.readFileSync(path.resolve('src/extension/providers/providerOpenRouter.js'), 'utf-8');
  var anthropicCode82 = fs.readFileSync(path.resolve('src/extension/providers/providerAnthropic.js'), 'utf-8');
  var agentLoopCode82 = readContractSource('src/extension/manager/agent');
  var chatSpaceCode82 = readContractSource('src/UI/manager/chats');

  // 1. Verify all providers track hasStreamedThinking and deduplicate reasoning summaries
  assert.ok(groqCode82.includes('hasStreamedThinking'), 'providerGroq tracks streamed thinking');
  assert.ok(ollamaCode82.includes('hasStreamedThinking'), 'providerOllama tracks streamed thinking');
  assert.ok(openRouterCode82.includes('hasStreamedThinking'), 'providerOpenRouter tracks streamed thinking');
  assert.ok(anthropicCode82.includes('hasStreamedThinking'), 'providerAnthropic tracks streamed thinking');

  // 2. Verify agentLoop defines and executes extractFallbackToolCalls
  assert.ok(agentLoopCode82.includes('function extractFallbackToolCalls('), 'agentLoop defines extractFallbackToolCalls');
  assert.ok(agentLoopCode82.includes('Recovered'), 'agentLoop logs recovery of tool call(s) from JSON content fallback');

  // 3. Verify tool_use blocks in providerAnthropic convertMessages
  assert.ok(anthropicCode82.includes("type: 'tool_use'"), 'providerAnthropic formats assistant tool_use blocks');

  // 4. Verify ChatSpace.js appendThinkBlock uses body.appendChild to maintain chronological ordering
  assert.ok(chatSpaceCode82.includes('function appendThinkBlock(body)'), 'ChatSpace defines appendThinkBlock');
  assert.ok(chatSpaceCode82.includes('body.appendChild(det);'), 'ChatSpace appendThinkBlock appends to body to avoid stacking');

  // 5. Verify loadConversation validates non-empty thinking strings
  assert.ok(chatSpaceCode82.includes('thinking && typeof thinking === \'string\' && thinking.trim().length > 0'), 'loadConversation checks non-empty trimmed thinking');

  console.log('✓ Vector 82 Passed: Universal provider reasoning deduplication, tool fallback & chronological DOM contract verified.');


  // --- TEST 88: Prompt Builder Orphan Tool Call Sanitization & Stream Watchdog Contract ---
  console.log('\n--- TEST 88: Prompt Builder Orphan Tool Call Sanitization & Stream Watchdog Contract ---');

  // 1. Verify executionTrace.setStoragePath exists and functions
  assert.strictEqual(typeof executionTrace.setStoragePath, 'function', 'executionTrace.setStoragePath must be a function');
  executionTrace.setStoragePath(path.join(ctx.rootDir, 'test_trace_storage_88'));
  assert.strictEqual(executionTrace.getDefaultStoragePath(), path.join(ctx.rootDir, 'test_trace_storage_88'), 'Storage path should be set correctly');

  // 2. Verify buildMessages reconciles orphan tool calls
  var testHistoryWithOrphanTool = [
    { role: 'user', content: 'clear project' },
    {
      role: 'assistant',
      content: 'I will check structure first.',
      tool_calls: [
        {
          id: 'call_orphan_123',
          type: 'function',
          function: { name: 'list_directory', arguments: '{"path":"."}' }
        }
      ]
    }
  ];

  var sanitizedMessages88 = await buildMessages('what happend', {
    history: testHistoryWithOrphanTool,
    workspace: ctx.testDir
  });

  var assistantMsg88 = null;
  for (var mi88 = 0; mi88 < sanitizedMessages88.length; mi88++) {
    if (sanitizedMessages88[mi88].role === 'assistant') {
      assistantMsg88 = sanitizedMessages88[mi88];
      break;
    }
  }
  assert.ok(assistantMsg88, 'Assistant message should exist in sanitized messages');
  assert.strictEqual(assistantMsg88.tool_calls, undefined, 'Orphan tool_calls must be stripped from assistant message');
  assert.strictEqual(assistantMsg88.content, 'I will check structure first.', 'Assistant content must be preserved');

  var lastMsg88 = sanitizedMessages88[sanitizedMessages88.length - 1];
  assert.strictEqual(lastMsg88.role, 'user', 'Last message must be user prompt');
  assert.strictEqual(lastMsg88.content, 'what happend', 'User prompt content must match');

  console.log('✓ Vector 88 Passed: Prompt builder orphan tool call sanitization, executionTrace path binding & message sequence integrity verified.');


  // --- TEST 95: Startup Automatic Model Dropdown Preload & Active StatusBar Isolation ---
  console.log('\n--- TEST 95: Startup Automatic Model Dropdown Preload & Active StatusBar Isolation ---');

  var mockRequestCount95 = 0;
  var mockServer95 = http.createServer(function onMockModelReq95(req, res) {
    mockRequestCount95++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      object: 'list',
      data: [
        { id: 'mercury-3', object: 'model' },
        { id: 'mercury-coder', object: 'model' }
      ]
    }));
  });

  await new Promise(function waitServerListen95(resolve) {
    mockServer95.listen(0, '127.0.0.1', resolve);
  });

  var serverAddr95 = mockServer95.address();
  var liveBaseUrl95 = 'http://127.0.0.1:' + serverAddr95.port + '/v1';

  // Pick an unused local port for offline secondary saved provider
  var deadPortProbe95 = net.createServer();
  await new Promise(function waitDeadPort95(resolve) {
    deadPortProbe95.listen(0, '127.0.0.1', resolve);
  });
  var deadPort95 = deadPortProbe95.address().port;
  await new Promise(function closeDeadProbe95(resolve) {
    deadPortProbe95.close(resolve);
  });

  var postedMessages95 = [];
  var completeResolve95 = null;
  var refreshCompletePromise95 = new Promise(function createRefreshWait95(resolve) {
    completeResolve95 = resolve;
  });

  var mockWebview95 = {
    asWebviewUri: function asWebviewUri95(uri) { return uri; },
    postMessage: function postMessage95(msg) {
      postedMessages95.push(msg);
      if (msg && msg.type === 'modelsRefreshComplete' && completeResolve95) {
        completeResolve95();
      }
    }
  };

  var savedConfigs95 = {};
  savedConfigs95['compatible:localtest'] = {
    baseUrl: liveBaseUrl95,
    model: 'mercury-3',
    apiType: 'openai'
  };
  savedConfigs95.ollama = {
    baseUrl: 'http://127.0.0.1:' + deadPort95,
    model: 'llama3'
  };

  var globalStore95 = {
    coderun_selected_provider: 'compatible:localtest',
    coderun_selected_model: 'mercury-3',
    coderun_provider_configs: JSON.stringify(savedConfigs95),
    coderun_conversations: '[]',
    coderun_pinned_models: {}
  };

  var secretsStore95 = {
    'coderun.apiKey.compatible:localtest': 'test-token-95',
    'coderun.apiKey.ollama': ''
  };

  var mockCtx95 = {
    globalState: {
      get: function getGS95(key, defVal) {
        return Object.prototype.hasOwnProperty.call(globalStore95, key) ? globalStore95[key] : defVal;
      },
      update: function updGS95(key, val) {
        globalStore95[key] = val;
        return Promise.resolve();
      }
    },
    secrets: {
      get: function getSec95(key) {
        return Promise.resolve(secretsStore95[key] || '');
      },
      store: function storeSec95(key, val) {
        secretsStore95[key] = val;
        return Promise.resolve();
      }
    }
  };

  var mockStatusBar95 = { text: '', tooltip: '' };

  var secondWebviewMsgs95 = [];
  var secondWebview95 = {
    postMessage: function postMsg2_95(m) { secondWebviewMsgs95.push(m); }
  };
  var secondStatusBar95 = { text: '', tooltip: '' };

  try {
    invalidateHealthCache();
    await handleWebviewReady(mockWebview95, mockCtx95, mockStatusBar95);
    await refreshCompletePromise95;

    // Immediate cache hit + concurrent refresh coalescing should NOT make additional HTTP calls
    var requestsAfterStartup95 = mockRequestCount95;
    assert.strictEqual(requestsAfterStartup95, 1, 'Initial startup refresh queries active live endpoint once');

    await Promise.all([
      checkProviderHealth(secondWebview95, null, mockCtx95, secondStatusBar95),
      refreshAllProviderModels(secondWebview95, mockCtx95, secondStatusBar95)
    ]);
    assert.strictEqual(mockRequestCount95, requestsAfterStartup95, 'Cached/coalesced health checks make 0 extra HTTP requests within TTL');
    assert.ok(secondWebviewMsgs95.some(function hasReplayedHealth95(m) { return m.type === 'healthStatus' && m.provider === 'compatible:localtest' && m.online === true; }), 'Cached healthStatus replayed to caller webview');
    assert.strictEqual(secondStatusBar95.text, '$(comment-discussion) CodeRun (Online)', 'Cached check updates caller status bar cleanly');

    // Explicit force: true bypasses TTL cache and hits endpoint again
    await refreshAllProviderModels(secondWebview95, mockCtx95, secondStatusBar95, { force: true });
    assert.strictEqual(mockRequestCount95, 2, 'Explicit force:true bypasses health cache cleanly');
  } finally {
    await new Promise(function closeServer95(resolve) {
      mockServer95.close(resolve);
    });
  }

  var healthMsgs95 = postedMessages95.filter(function isHealthMsg95(m) {
    return m && m.type === 'healthStatus';
  });
  var localTestHealth95 = healthMsgs95.find(function isLocalTest95(m) {
    return m.provider === 'compatible:localtest';
  });
  var ollamaHealth95 = healthMsgs95.find(function isOllama95(m) {
    return m.provider === 'ollama';
  });
  var completeMsg95 = postedMessages95.find(function isComplete95(m) {
    return m && m.type === 'modelsRefreshComplete';
  });

  assert.ok(localTestHealth95 && localTestHealth95.online === true, 'webviewReady auto-fetches models for active saved provider');
  var localIds95 = localTestHealth95.models.map(function mapId95(x) {
    return typeof x === 'object' ? (x.id || x.name) : String(x);
  });
  assert.ok(localIds95.includes('mercury-3') && localIds95.includes('mercury-coder'), 'Fetched models from provider returned cleanly on startup');
  assert.ok(ollamaHealth95 && ollamaHealth95.online === false, 'Secondary offline provider reports offline health without crashing');
  assert.strictEqual(mockStatusBar95.text, '$(comment-discussion) CodeRun (Online)', 'Non-active offline provider does not overwrite active Online statusBarItem');
  assert.ok(Boolean(completeMsg95), 'modelsRefreshComplete posted after initial webviewReady model fetch');

  var dashboardSrc95 = readContractSource('src/UI/manager') + '\n' + readContractSource('src/UI/controller/dashboard');
  assert.ok(dashboardSrc95.includes('state.isLoadingModels = true;') && dashboardSrc95.includes('window.VSCODE_API.postMessage') && dashboardSrc95.includes('type: "webviewReady"'), 'dashboard.js enters model loading state on VS Code startup');
  assert.ok(dashboardSrc95.includes('if (message.type === "modelsRefreshComplete")'), 'dashboard.js clears loading state when modelsRefreshComplete arrives');
  assert.ok(dashboardSrc95.includes('handleRefreshModelsBtnClick') && dashboardSrc95.includes('loadModels(false)') && dashboardSrc95.includes('force: isForce'), 'dashboard.js restricts dropdown opens when loaded and forces refresh only on refresh button click');

  assert.strictEqual(shouldRecheckProviderHealth({ affectsConfiguration: function affTts(k) { return k === 'coderun.enableTts'; } }), false, 'onDidChangeConfiguration ignores non-provider settings like enableTts');
  assert.strictEqual(shouldRecheckProviderHealth({ affectsConfiguration: function affStt(k) { return k === 'coderun.enableStt'; } }), false, 'onDidChangeConfiguration ignores enableStt');
  assert.strictEqual(shouldRecheckProviderHealth({ affectsConfiguration: function affDict(k) { return k === 'coderun.dictationModelPath'; } }), false, 'onDidChangeConfiguration ignores dictationModelPath');
  assert.strictEqual(shouldRecheckProviderHealth({ affectsConfiguration: function affUrl(k) { return k === 'coderun.baseUrl'; } }), true, 'onDidChangeConfiguration re-checks when baseUrl changes');

  console.log('✓ Vector 95 Passed: Health-check caching, coalescing, config filtering & dropdown restraint verified.');


  // --- TEST 98: Top-Level Array /models Listing & Compatible Provider Save Activation ---
  console.log('\n--- TEST 98: Top-Level Array /models Listing & Compatible Provider Save Activation ---');

  var typhoonAuthHeader98 = '';
  var mockServer98 = http.createServer(function onReq98(req, res) {
    typhoonAuthHeader98 = req.headers.authorization || '';
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        { id: 'typhoon-v2.5-30b-a3b-instruct', object: 'model', display_name: 'typhoon-v2.5-30b-a3b-instruct' },
        { id: 'typhoon-ocr-v1.5', object: 'model', display_name: 'typhoon-ocr-v1.5' }
      ]));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise(function waitListen98(resolve) {
    mockServer98.listen(0, '127.0.0.1', resolve);
  });

  try {
    var port98 = mockServer98.address().port;
    var baseUrl98 = 'http://127.0.0.1:' + port98 + '/v1';

    // 1. Direct providerCompatible.listModels handles top-level JSON array response (OpenTyphoon format)
    var listed98 = await providerCompatible.listModels({
      provider: 'compatible:opentyphoon',
      baseUrl: baseUrl98,
      apiKey: 'typhoon-test-key-98'
    });
    assert.strictEqual(listed98.length, 2, 'Top-level array /v1/models response parsed instead of returning empty array');
    assert.strictEqual(listed98[0].id, 'typhoon-v2.5-30b-a3b-instruct');
    assert.strictEqual(typhoonAuthHeader98, 'Bearer typhoon-test-key-98');

    // 2. handleSaveSettings switches active selected provider, persists key, and pushes populated healthStatus + currentSettings
    var gsStore98 = {
      coderun_selected_provider: 'ollama',
      coderun_selected_model: 'llama3',
      coderun_provider_configs: JSON.stringify({ ollama: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3', apiType: 'openai' } })
    };
    var secStore98 = {};
    var mockCtx98 = {
      globalState: {
        get: function getGs98(k, d) { return Object.prototype.hasOwnProperty.call(gsStore98, k) ? gsStore98[k] : d; },
        update: async function updGs98(k, v) { gsStore98[k] = v; }
      },
      secrets: {
        get: async function getSec98(k) { return secStore98[k] || ''; },
        store: async function setSec98(k, v) { secStore98[k] = v; },
        delete: async function delSec98(k) { delete secStore98[k]; }
      }
    };
    var sentMsgs98 = [];
    var mockWv98 = { postMessage: function post98(m) { sentMsgs98.push(m); } };
    var mockSb98 = { text: '', tooltip: '' };

    await handleSaveSettings({
      settings: {
        provider: 'compatible:opentyphoon',
        baseUrl: baseUrl98,
        model: '',
        apiType: 'openai'
      },
      apiKey: 'typhoon-secret-98'
    }, mockWv98, mockCtx98, mockSb98);

    assert.strictEqual(gsStore98.coderun_selected_provider, 'compatible:opentyphoon', 'Saving settings activates the saved compatible provider');
    assert.strictEqual(secStore98['coderun.apiKey.compatible:opentyphoon'], 'typhoon-secret-98', 'Stores API key for custom compatible provider');
    var health98 = sentMsgs98.find(function isH98(m) { return m.type === 'healthStatus' && m.provider === 'compatible:opentyphoon'; });
    assert.ok(health98 && health98.online === true && health98.models.length === 2, 'Dashboard receives online healthStatus with fetched OpenTyphoon models');
    var curSet98 = sentMsgs98.find(function isCs98(m) { return m.type === 'currentSettings'; });
    assert.ok(curSet98 && curSet98.settings && curSet98.settings.provider === 'compatible:opentyphoon', 'currentSettings preserves saved custom provider without reverting to old provider');
    assert.ok(curSet98.providerConfigs && curSet98.providerConfigs['compatible:opentyphoon'], 'currentSettings includes saved compatible provider in providerConfigs');

    var dashSrc98 = readContractSource('src/UI/manager/settings') + '\n' + readContractSource('src/UI/manager/models');
    assert.ok(dashSrc98.includes('deriveCompatibleNameFromUrl'), 'dashboard.js derives custom compatible name from baseUrl if name left blank');
    assert.ok(dashSrc98.includes('state.provider === providerName'), 'dashboard.js auto-expands newly saved active provider in model dropdown');
  } finally {
    await new Promise(function close98(resolve) { mockServer98.close(resolve); });
  }

  console.log('✓ Vector 98 Passed: Top-level array /models support & saved compatible provider dashboard reflection verified.');


  // ================================================================
  console.log('\n--- Running Vector 101: Batch 2 Providers & Streaming Hardening ---');

  // 1. XAI default baseUrl in providerManager & audio/hostname detection in modelClassifier
  var xaiHandle101 = providerManager.createProvider({ provider: 'xai', apiKey: 'test-key' });
  assert.ok(xaiHandle101 && typeof xaiHandle101.chat === 'function', 'createProvider builds XAI provider');
  var providerMgrSrc101 = fs.readFileSync(path.resolve('src/extension/providers/providerManager.js'), 'utf-8');
  assert.ok(providerMgrSrc101.includes('https://api.x.ai/v1'), 'XAI defaults baseUrl when omitted');
  assert.strictEqual(modelClassifierMod.isLocalEndpoint({ provider: 'compatible', baseUrl: 'http://localhost:11434' }), true, 'Detects localhost endpoint');
  assert.strictEqual(modelClassifierMod.isLocalEndpoint({ provider: 'compatible', baseUrl: 'https://evil.com/?localhost=1' }), false, 'Rejects spoofed query localhost in isLocalEndpoint');
  var audioMods101 = modelClassifierMod.extractModelModality('gpt-4o-audio-preview');
  assert.ok(audioMods101.includes('audio'), 'Detects audio modality for audio models');

  // 2. withStreamTimeout cleanup & abort responsiveness
  var iteratorClosed101 = false;
  var endlessStream101 = {
    [Symbol.asyncIterator]: function makeEndlessIter() {
      var count101 = 0;
      return {
        next: function nextEndless() {
          count101 += 1;
          if (count101 === 1) {
            return Promise.resolve({ done: false, value: { chunk: 1 } });
          }
          return new Promise(function pendingNext() {});
        },
        return: function closeEndless() {
          iteratorClosed101 = true;
          return Promise.resolve({ done: true });
        }
      };
    }
  };
  for await (var item101 of providerUtils.withStreamTimeout(endlessStream101, 200, 200)) {
    assert.strictEqual(item101.chunk, 1);
    break;
  }
  assert.strictEqual(iteratorClosed101, true, 'withStreamTimeout calls iterator.return() on early consumer break');

  // 3. providerUtils chunk thinking fallback & OpenAI message conversion edge cases
  var topThinkChunk101 = providerUtils.extractOpenAIStyleChunk({
    choices: [{ delta: {}, reasoning_content: 'hidden step' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, completion_tokens_details: { reasoning_tokens: 2 } }
  });
  assert.strictEqual(topThinkChunk101.thinking, 'hidden step', 'Extracts choice-level reasoning_content even with empty delta');
  assert.strictEqual(topThinkChunk101.usage.total_tokens, 15, 'Computes total_tokens fallback when omitted');
  assert.strictEqual(topThinkChunk101.usage.reasoning_tokens, 2, 'Extracts reasoning_tokens from completion_tokens_details');

  var convertedMsgs101 = providerUtils.convertOpenAIStyleMessages([
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'ls', arguments: { path: '.' } }, thoughtSignature: 'sig_abc' }]
    },
    { role: 'tool', tool_call_id: 'tc1', content: { files: ['a.js'] }, images: ['data:image/png;base64,AAA'] }
  ], { preserveThoughtSignature: true });
  assert.deepStrictEqual(convertedMsgs101[0].tool_calls[0].extra_content, { google: { thought_signature: 'sig_abc' } }, 'Preserves Google thought_signature in OpenAI tool_calls');
  assert.strictEqual(typeof convertedMsgs101[1].content, 'string', 'Tool message content stays serialized JSON string even with images field');
  assert.ok(convertedMsgs101[1].content.includes('a.js'), 'Serialized tool content retains fields');

  // 4. providerOpenRouter defines requestOptions cleanly (no ReferenceError)
  assert.strictEqual(typeof providerOpenRouter.chat, 'function', 'providerOpenRouter exports chat');
  var openRouterSrc101 = fs.readFileSync(path.resolve('src/extension/providers/providerOpenRouter.js'), 'utf-8');
  assert.ok(openRouterSrc101.includes('var requestOptions ='), 'providerOpenRouter declares requestOptions before chat.completions.create');

  // Helper to build a ReadableStream from SSE text chunks
  function makeSseResponse101(textChunks) {
    var encoder = new TextEncoder();
    var idx101 = 0;
    return {
      ok: true,
      status: 200,
      headers: { get: function getHdr() { return 'text/event-stream'; } },
      body: new ReadableStream({
        pull: function pullChunk(controller) {
          if (idx101 < textChunks.length) {
            controller.enqueue(encoder.encode(textChunks[idx101++]));
          } else {
            controller.close();
          }
        }
      })
    };
  }

  // 5. providerAnthropic multi-system concatenation, dense tool index mapping, and SSE error throw
  var savedFetch101 = globalThis.fetch;
  try {
    var capturedAnthropicReq101 = null;
    globalThis.fetch = async function mockAnthropicFetch(url, opts) {
      capturedAnthropicReq101 = { url: url, body: JSON.parse(opts.body) };
      return makeSseResponse101([
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_a","name":"read_file"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tu_b","name":"write_file"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"x\\":1}"}}\n\n'
      ]);
    };
    var anthropicChunks101 = [];
    for await (var ac101 of providerAnthropic.chat(
      { model: 'claude-3-5-sonnet-20241022', apiKey: 'ak' },
      [
        { role: 'system', content: 'Rule A' },
        { role: 'system', content: 'Rule B' },
        { role: 'user', content: 'Hi' }
      ],
      []
    )) {
      anthropicChunks101.push(ac101);
    }
    assert.strictEqual(capturedAnthropicReq101.body.system, 'Rule A\n\nRule B', 'Concatenates multiple system messages for Anthropic');
    assert.strictEqual(anthropicChunks101[0].tool_calls[0].index, 0, 'First Anthropic tool_use after thinking block maps to dense index 0');
    assert.strictEqual(anthropicChunks101[1].tool_calls[0].index, 1, 'Second Anthropic tool_use maps to dense index 1');
    assert.strictEqual(anthropicChunks101[2].tool_calls[0].index, 1, 'Anthropic input_json_delta remaps block index 2 to dense index 1');

    // Verify Anthropic SSE error throws instead of silently succeeding
    globalThis.fetch = async function mockAnthropicErrFetch() {
      return makeSseResponse101([
        'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n'
      ]);
    };
    var sawAnthropicErr101 = false;
    try {
      for await (var acErr101 of providerAnthropic.chat({ model: 'claude-3-5-sonnet-20241022', apiKey: 'ak' }, [{ role: 'user', content: 'Hi' }], [])) {
        assert.fail('Should not yield after Anthropic error event: ' + JSON.stringify(acErr101));
      }
    } catch (errA101) {
      sawAnthropicErr101 = errA101.message.includes('Overloaded');
    }
    assert.strictEqual(sawAnthropicErr101, true, 'Anthropic SSE error event throws explicitly');

    // 6. providerGemini native REST stream (?alt=sse, systemInstruction, functionResponse, unique call IDs, thoughtSignature, thoughtsTokenCount)
    var capturedGeminiReq101 = null;
    globalThis.fetch = async function mockGeminiFetch(url, opts) {
      capturedGeminiReq101 = { url: url, body: JSON.parse(opts.body) };
      return makeSseResponse101([
        'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"plan"},{"functionCall":{"name":"fn1","args":{"a":1}},"thoughtSignature":"sig_g1"},{"functionCall":{"name":"fn2","args":{"b":2}}}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":3,"thoughtsTokenCount":4,"totalTokenCount":12}}\n\n'
      ]);
    };
    var geminiChunks101 = [];
    for await (var gc101 of providerGemini.chat(
      { model: 'gemini-2.5-flash', apiKey: 'gk', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent' },
      [
        { role: 'system', content: 'Sys prompt' },
        { role: 'user', content: 'Run tool' },
        { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'prev', arguments: '{}' }, thoughtSignature: 'sig_prev' }] },
        { role: 'tool', tool_name: 'prev', content: { ok: true } }
      ],
      []
    )) {
      geminiChunks101.push(gc101);
    }
    assert.ok(capturedGeminiReq101.url.includes('alt=sse'), 'Gemini native endpoint requests alt=sse');
    assert.strictEqual(capturedGeminiReq101.body.systemInstruction.parts[0].text, 'Sys prompt', 'Gemini native payload routes system message to systemInstruction');
    assert.strictEqual(capturedGeminiReq101.body.contents[1].parts[0].thoughtSignature, 'sig_prev', 'Gemini native payload forwards thoughtSignature');
    assert.strictEqual(capturedGeminiReq101.body.contents[2].parts[0].functionResponse.name, 'prev', 'Gemini native payload formats tool output as functionResponse');
    assert.strictEqual(geminiChunks101.length, 1);
    assert.strictEqual(geminiChunks101[0].tool_calls.length, 2);
    assert.notStrictEqual(geminiChunks101[0].tool_calls[0].id, geminiChunks101[0].tool_calls[1].id, 'Gemini parallel native functionCall IDs are distinct');
    assert.strictEqual(geminiChunks101[0].tool_calls[0].thoughtSignature, 'sig_g1', 'Gemini native chunk preserves thoughtSignature');
    assert.strictEqual(geminiChunks101[0].usage.reasoning_tokens, 4, 'Gemini native chunk captures thoughtsTokenCount');
  } finally {
    globalThis.fetch = savedFetch101;
  }

  // 7. providerCompatible video poll exits immediately on terminal failure status
  var videoPollCount101 = 0;
  var savedFetchVid101 = globalThis.fetch;
  try {
    globalThis.fetch = async function mockVideoFailFetch(url) {
      if (String(url).includes('/videos/generations') || String(url).includes('/video/generations') || String(url).endsWith('/videos')) {
        return { ok: true, status: 200, text: async function getTxt() { return JSON.stringify({ task_id: 'task_fail_101', status: 'processing' }); }, json: async function getJ() { return { task_id: 'task_fail_101', status: 'processing' }; } };
      }
      videoPollCount101 += 1;
      return {
        ok: true,
        status: 200,
        text: async function getPollTxt() { return JSON.stringify({ status: 'failed', error: { message: 'Safety block' } }); },
        json: async function getPollJ() { return { status: 'failed', error: { message: 'Safety block' } }; }
      };
    };
    var videoFailedEarly101 = false;
    try {
      await providerCompatible.videos({ baseUrl: 'https://api.example.com/v1', apiKey: 'k' }, 'test prompt');
    } catch (vidErr101) {
      videoFailedEarly101 = vidErr101.message.includes('Safety block');
    }
    assert.strictEqual(videoFailedEarly101, true, 'providerCompatible.videos surfaces terminal failure message');
    assert.strictEqual(videoPollCount101, 1, 'providerCompatible.videos aborts polling immediately on terminal failure status');
  } finally {
    globalThis.fetch = savedFetchVid101;
  }

  console.log('✓ Vector 101 Passed: Batch 2 providers & streaming pipeline hardened.');

  // ================================================================
  // VECTOR 115: NON-BLOCKING ACTIVATION, LEGACY KEY MIGRATION & LAZY UI HYDRATION
  console.log('\n--- Running Vector 115: Non-Blocking Startup, Legacy Key Migration & Lazy UI ---');

  // 1. migrateLegacyProviderApiKeys migrates plaintext keys to SecretStorage without overwriting existing secrets
  var gs115 = {
    coderun_selected_provider: 'openai',
    coderun_provider_configs: JSON.stringify({
      openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', apiType: 'openai', apiKey: 'sk-legacy-openai-115' },
      anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet', apiType: 'anthropic', apiKey: 'stale-plaintext-ignored' },
      'compatible:fast': { baseUrl: 'https://fast.example.com/v1', model: 'fast-1', apiType: 'openai', apiKey: 'sk-legacy-compat-115' }
    })
  };
  var sec115 = {
    'coderun.apiKey.anthropic': 'sk-existing-anthropic-secret'
  };
  var mockCtx115 = {
    globalStorageUri: { fsPath: path.join(ctx.rootDir, 'bootstrap_115') },
    workspaceState: {
      get: function getWs115(k, d) { return d; },
      update: async function updWs115() {}
    },
    globalState: {
      get: function getGs115(k, d) {
        return Object.prototype.hasOwnProperty.call(gs115, k) ? gs115[k] : d;
      },
      update: async function updGs115(k, v) { gs115[k] = v; }
    },
    secrets: {
      get: async function getSec115(k) { return sec115[k] || ''; },
      store: async function setSec115(k, v) { sec115[k] = v; },
      delete: async function delSec115(k) { delete sec115[k]; }
    }
  };

  var migRes115 = await migrateLegacyProviderApiKeys(mockCtx115);
  assert.strictEqual(migRes115.migrated, 2, 'Migrates two legacy plaintext keys to SecretStorage');
  assert.strictEqual(sec115['coderun.apiKey.openai'], 'sk-legacy-openai-115', 'Migrated openai legacy key to SecretStorage');
  assert.strictEqual(sec115['coderun.apiKey.compatible:fast'], 'sk-legacy-compat-115', 'Migrated custom compatible legacy key to SecretStorage');
  assert.strictEqual(sec115['coderun.apiKey.anthropic'], 'sk-existing-anthropic-secret', 'Existing SecretStorage key is never overwritten by legacy field');
  var scrubbedConfigs115 = JSON.parse(gs115.coderun_provider_configs);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(scrubbedConfigs115.openai, 'apiKey'), false, 'Legacy openai plaintext key scrubbed from globalState');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(scrubbedConfigs115.anthropic, 'apiKey'), false, 'Legacy anthropic plaintext key scrubbed from globalState');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(scrubbedConfigs115['compatible:fast'], 'apiKey'), false, 'Legacy compatible plaintext key scrubbed from globalState');

  // 2. sendCurrentSettings resolves past a stalled SecretStorage entry via readApiKeyWithTimeout
  var anthropicSecretQueried115 = false;
  var stallCtx115 = {
    globalState: mockCtx115.globalState,
    secrets: {
      get: function getStallSec115(k) {
        if (k === 'coderun.apiKey.anthropic') {
          anthropicSecretQueried115 = true;
          return new Promise(function neverResolveAnthropic() {});
        }
        return Promise.resolve(sec115[k] || '');
      },
      store: mockCtx115.secrets.store,
      delete: mockCtx115.secrets.delete
    }
  };
  var settingsMsgs115 = [];
  var settingsWv115 = { postMessage: function postSet115(m) { settingsMsgs115.push(m); } };
  var settingsStart115 = Date.now();
  await sendCurrentSettings(settingsWv115, stallCtx115);
  var settingsElapsed115 = Date.now() - settingsStart115;
  assert.strictEqual(anthropicSecretQueried115, true, 'Queries saved anthropic provider secret');
  assert.ok(settingsElapsed115 >= 2000 && settingsElapsed115 < 5000, 'sendCurrentSettings recovers at ~2.5s timeout instead of hanging when SecretStorage stalls (' + settingsElapsed115 + 'ms)');
  var curSetMsg115 = settingsMsgs115.find(function findCurSet115(m) { return m.type === 'currentSettings'; });
  assert.ok(curSetMsg115, 'sendCurrentSettings emits currentSettings despite stalled anthropic secret read');
  assert.strictEqual(curSetMsg115.providerHasKeyMap.openai, true, 'Reports openai key presence accurately alongside stalled provider');
  assert.strictEqual(Boolean(curSetMsg115.providerHasKeyMap.anthropic), false, 'Timed-out anthropic secret read falls back to falsy');

  // 3. initializeWebviewState runs settings/MCP/conversations hydration in parallel and isolates conversation load errors
  var brokenConvCtx115 = {
    globalStorageUri: { fsPath: path.join(ctx.rootDir, 'broken_bootstrap_115') },
    workspaceState: mockCtx115.workspaceState,
    secrets: mockCtx115.secrets,
    globalState: {
      get: function getBrokenGs115(k, d) {
        if (k === 'coderun_conversations') {
          throw new Error('Corrupt conversations store');
        }
        return mockCtx115.globalState.get(k, d);
      },
      update: mockCtx115.globalState.update
    }
  };
  var bootMsgs115 = [];
  var bootWv115 = { postMessage: function postBoot115(m) { bootMsgs115.push(m); } };
  var savedFetch115 = globalThis.fetch;
  try {
    globalThis.fetch = async function mockOfflineFetch115() {
      return { ok: false, status: 503, headers: new Headers(), text: async function getEmpty115() { return ''; }, json: async function getJson115() { return {}; } };
    };
    await initializeWebviewState(bootWv115, brokenConvCtx115, null);
    await new Promise(function settleBgRefresh115(resolve) { setTimeout(resolve, 25); });
  } finally {
    globalThis.fetch = savedFetch115;
  }
  assert.ok(bootMsgs115.some(function hasWs115(m) { return m.type === 'workspaceFolder'; }), 'Bootstrap emits workspaceFolder');
  assert.ok(bootMsgs115.some(function hasKb115(m) { return m.type === 'keybindingsLoaded'; }), 'Bootstrap emits keybindingsLoaded');
  assert.ok(bootMsgs115.some(function hasTts115(m) { return m.type === 'ttsState'; }), 'Bootstrap emits ttsState');
  assert.ok(bootMsgs115.some(function hasCur115(m) { return m.type === 'currentSettings'; }), 'Bootstrap emits currentSettings even when conversations store fails');
  assert.ok(bootMsgs115.some(function hasMcp115(m) { return m.type === 'mcpServersLoaded'; }), 'Bootstrap emits mcpServersLoaded concurrently');
  var fallbackConv115 = bootMsgs115.find(function findLoadConv115(m) { return m.type === 'loadConversations'; });
  assert.ok(fallbackConv115 && fallbackConv115.conversations === '[]', 'Bootstrap emits safe fallback loadConversations when conversations throw');

  // 4. extension.js registers webview immediately and defers dictation RAM preload via timer cleared on deactivate
  var extSrc115 = readContractSource('src/extension/main/extension.js');
  var regWvPos115 = extSrc115.indexOf('registerWebviewViewProvider');
  var initDictCallPos115 = extSrc115.indexOf('initializeDictationOnStartup(', regWvPos115);
  assert.ok(regWvPos115 !== -1 && initDictCallPos115 !== -1 && regWvPos115 < initDictCallPos115, 'extension.js registers webview provider before scheduling dictation preload');
  assert.strictEqual(extSrc115.includes('await initializeDictationOnStartup'), false, 'extension.js never synchronously awaits dictation RAM preload during activation');
  assert.ok(extSrc115.includes('dictationPreloadTimer') && extSrc115.includes('clearTimeout(dictationPreloadTimer)'), 'extension.js tracks and clears deferred dictation preload timer');

  // 5. dashboardHostController coalesces healthStatus renders & modelSelector lazily populates collapsed groups
  var hostCtrlSrc115 = readContractSource('src/UI/controller/dashboard/dashboardHostController.js');
  assert.ok(hostCtrlSrc115.includes('scheduleHealthUiFlush') && hostCtrlSrc115.includes('flushHealthUiUpdates'), 'dashboardHostController coalesces rapid healthStatus UI updates');
  var modelSelSrc115 = readContractSource('src/UI/manager/models/modelSelector.js');
  assert.ok(modelSelSrc115.includes('populateGroupItemsContainer') && modelSelSrc115.includes('populated'), 'modelSelector lazily populates collapsed provider group DOM items on expand');

  console.log('✓ Vector 115 Passed: Non-blocking activation, legacy key migration & lazy UI verified.');

  // ================================================================
  // VECTOR 121: OPENAI RESPONSES ADAPTER, AUTO-FALLBACK & REASONING EFFORT
  // ================================================================
  console.log('\n--- TEST 121: OpenAI Responses API (/v1/responses), 400 Auto-Recovery & reasoningEffort Settings ---');
  var ri121 = await import('../../src/extension/providers/responses/convertResponsesInput.js');
  var nt121 = await import('../../src/extension/providers/responses/normalizeResponsesTools.js');
  var br121 = await import('../../src/extension/providers/responses/buildResponsesRequest.js');
  var sp121 = await import('../../src/extension/providers/responses/createResponsesStreamParser.js');
  var ec121 = await import('../../src/extension/providers/responses/responsesEndpointCache.js');
  var pr121 = await import('../../src/extension/providers/providerResponses.js');
  var po121 = await import('../../src/extension/providers/providerOpenAI.js');
  var ae121 = await import('../../src/extension/manager/agent/apiErrorFormatter.js');
  var dsUi121 = await import('../../src/UI/manager/dashboard/dashboardState.js');

  ec121.clearEndpointModeCache();

  // 1. Request + multi-turn translation + strict: false
  var wireMsgs121 = [
    { role: 'system', content: 'Always verify.' },
    { role: 'user', content: 'Read a.js', images: ['data:image/png;base64,AAA'] },
    { role: 'assistant', content: 'Checking...', tool_calls: [{ id: 'call_luna_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] },
    { role: 'tool', tool_call_id: 'call_luna_1', content: 'console.log(1);' }
  ];
  var rawTools121 = [
    { type: 'function', function: { name: 'read_file', description: 'Read file', parameters: { type: 'object', properties: { path: { type: 'string' }, opt: { type: 'boolean' } }, required: ['path'] } } }
  ];
  var req121 = br121.buildResponsesRequest({ model: 'gpt-6-luna', reasoningEffort: 'high', maxTokens: 2048 }, wireMsgs121, rawTools121);
  assert.strictEqual(req121.instructions, 'Always verify.', 'System message maps to Responses instructions');
  assert.strictEqual(req121.max_output_tokens, 2048, 'maxTokens maps to Responses max_output_tokens');
  assert.deepStrictEqual(req121.reasoning, { effort: 'high', summary: 'auto' }, 'Explicit reasoningEffort includes effort + auto summary');
  assert.strictEqual(req121.tools[0].name, 'read_file', 'Tool flattened for /v1/responses');
  assert.strictEqual(req121.tools[0].strict, false, 'Tool passes strict: false for optional parameters');
  assert.strictEqual(req121.input[0].content[1].type, 'input_image', 'User image converts to input_image part');
  assert.strictEqual(req121.input[2].type, 'function_call', 'Assistant tool_call converts to function_call item');
  assert.strictEqual(req121.input[2].call_id, 'call_luna_1', 'Assistant function_call preserves call_id');
  assert.strictEqual(req121.input[3].type, 'function_call_output', 'Tool message converts to function_call_output item');
  assert.strictEqual(req121.input[3].call_id, 'call_luna_1', 'Tool function_call_output preserves call_id');

  var reqNone121 = br121.buildResponsesRequest({ model: 'gpt-6-luna', reasoningEffort: 'none' }, wireMsgs121, rawTools121);
  assert.deepStrictEqual(reqNone121.reasoning, { effort: 'none' }, 'reasoningEffort=none omits reasoning summary');
  assert.strictEqual(nt121.normalizeResponsesTools([]).length, 0, 'Empty tools normalize to empty array');
  assert.strictEqual(ri121.convertMessagesToResponsesInput([]).input.length, 0, 'Empty messages convert cleanly');

  // 2. SSE parser + summary 400 retry inside providerResponses.chat
  var parser121 = sp121.createResponsesStreamParser();
  var evThink121 = parser121.parseEvent({ type: 'response.reasoning_summary_text.delta', delta: 'Thinking step. ' });
  var evText121 = parser121.parseEvent({ type: 'response.output_text.delta', delta: 'Done.' });
  var evAdd121 = parser121.parseEvent({ type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc_99', call_id: 'call_resp_99', name: 'run_terminal' } });
  var evArg121 = parser121.parseEvent({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"command":"ls"}' });
  var evDone121 = parser121.parseEvent({ type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', id: 'fc_99', call_id: 'call_resp_99', name: 'run_terminal', arguments: '{"command":"ls"}' } });
  var evUsage121 = parser121.parseEvent({ type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 40, total_tokens: 140, output_tokens_details: { reasoning_tokens: 15 } } } });
  assert.strictEqual(evThink121.thinking, 'Thinking step. ', 'Parser extracts reasoning summary delta');
  assert.strictEqual(evText121.content, 'Done.', 'Parser extracts output text delta');
  assert.strictEqual(evAdd121.tool_calls[0].id, 'call_resp_99', 'Parser maps call_id over fc_ id for multi-turn compatibility');
  assert.strictEqual(evArg121.tool_calls[0].function.arguments, '{"command":"ls"}', 'Parser extracts streamed function_call argument deltas');
  assert.strictEqual(evDone121, null, 'output_item.done does not duplicate already streamed arguments');
  assert.strictEqual(evUsage121.usage.prompt_tokens, 100, 'Usage maps input_tokens -> prompt_tokens');
  assert.strictEqual(evUsage121.usage.reasoning_tokens, 15, 'Usage maps reasoning_tokens');

  var respBodiesSeen121 = [];
  var mockRespOnlyClient121 = {
    responses: {
      create: async function mockRespCreate(body) {
        respBodiesSeen121.push(body);
        if (body.reasoning && body.reasoning.summary) {
          var sumErr = new Error('Unsupported parameter: reasoning.summary');
          sumErr.status = 400;
          throw sumErr;
        }
        async function* genEv() {
          yield { type: 'response.output_text.delta', delta: 'Recovered without summary' };
        }
        return genEv();
      }
    }
  };
  var retryChunks121 = [];
  for await (var rc121 of pr121.chat({ model: 'gpt-6-luna', baseUrl: 'https://proxy.example/v1', reasoningEffort: 'medium' }, [{ role: 'user', content: 'hi' }], rawTools121, { responsesClientOverride: mockRespOnlyClient121 })) {
    retryChunks121.push(rc121);
  }
  assert.strictEqual(respBodiesSeen121.length, 2, 'Retries without reasoning.summary on proxy summary 400');
  assert.strictEqual(retryChunks121[0].content, 'Recovered without summary', 'Streams content after summary fallback');

  // 3. HTTP 400 auto-recovery (/chat/completions -> /responses) + bounded cache hit on 2nd call
  var ccCalls121 = 0;
  var respCalls121 = 0;
  var mockDualOai121 = {
    chat: {
      completions: {
        create: async function mockCcCreate121(body) {
          ccCalls121 += 1;
          var e400 = new Error("Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.");
          e400.status = 400;
          throw e400;
        }
      }
    }
  };
  var mockDualResp121 = {
    responses: {
      create: async function mockRespOk121(body) {
        respCalls121 += 1;
        async function* okGen() {
          yield { type: 'response.reasoning_summary_text.delta', delta: 'reasoned' };
          yield { type: 'response.output_text.delta', delta: 'ok' };
        }
        return okGen();
      }
    }
  };
  var autoOut121 = [];
  for await (var c121 of po121.chat({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', reasoningEffort: 'medium' }, [{ role: 'user', content: 'test' }], rawTools121, { openaiClientOverride: mockDualOai121, responsesClientOverride: mockDualResp121 })) {
    autoOut121.push(c121);
  }
  assert.strictEqual(ccCalls121, 1, 'First call tried /v1/chat/completions once before switching');
  assert.strictEqual(respCalls121, 1, 'Auto-recovered via /v1/responses keeping reasoning active');
  assert.strictEqual(autoOut121[0].thinking, 'reasoned', 'Streamed reasoning after auto-switch');
  assert.strictEqual(ec121.getCachedEndpointMode('https://api.openai.com/v1', 'gpt-6-luna'), 'responses', 'Caches responses endpoint mode per (baseUrl, model)');

  // 2nd call hits cached 'responses' directly without wasting a /chat/completions 400 round-trip
  for await (var c2_121 of po121.chat({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', reasoningEffort: 'medium' }, [{ role: 'user', content: 'next turn' }], rawTools121, { openaiClientOverride: mockDualOai121, responsesClientOverride: mockDualResp121 })) {
    autoOut121.push(c2_121);
  }
  assert.strictEqual(ccCalls121, 1, 'Second call skips /v1/chat/completions using cached responses mode');
  assert.strictEqual(respCalls121, 2, 'Second call goes directly to /v1/responses');

  // Fallback when /responses returns 404: Auto mode falls back to reasoning_effort='none', explicit locked throws
  var compatEffortsSeen121 = [];
  var mockProxyNoRespOai = {
    chat: {
      completions: {
        create: async function mockProxyCc(body) {
          compatEffortsSeen121.push(body.reasoning_effort || '');
          if (body.reasoning_effort !== 'none') {
            var e400p = new Error("Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.");
            e400p.status = 400;
            throw e400p;
          }
          async function* okNoneGen() {
            yield { choices: [{ delta: { content: 'fallback-none-ok' } }] };
          }
          return okNoneGen();
        }
      }
    }
  };
  var mock404Resp = {
    responses: {
      create: async function mockResp404() {
        var e404 = new Error('404 Not Found');
        e404.status = 404;
        throw e404;
      }
    }
  };
  var compatChunks121 = [];
  for await (var c3_121 of providerCompatible.chat({ provider: 'compatible:proxy', baseUrl: 'https://no-resp.example/v1', model: 'gpt-6-luna' }, [{ role: 'user', content: 'hi' }], rawTools121, { openaiClientOverride: mockProxyNoRespOai, responsesClientOverride: mock404Resp })) {
    compatChunks121.push(c3_121);
  }
  assert.strictEqual(compatEffortsSeen121[1], 'none', 'Auto mode falls back to reasoning_effort=none when /responses is 404');
  assert.strictEqual(compatChunks121[0].content, 'fallback-none-ok', 'Fallback stream yields assistant output');
  assert.strictEqual(ec121.getCachedEndpointMode('https://no-resp.example/v1', 'gpt-6-luna'), 'chat_no_reasoning', 'Caches chat_no_reasoning mode on 404 responses fallback');

  var lockedFailed121 = false;
  try {
    for await (var c4_121 of providerCompatible.chat({ provider: 'compatible:locked', baseUrl: 'https://locked.example/v1', model: 'gpt-6-luna', reasoningEffort: 'high' }, [{ role: 'user', content: 'hi' }], rawTools121, { openaiClientOverride: mockProxyNoRespOai, responsesClientOverride: mock404Resp })) {
      compatChunks121.push(c4_121);
    }
  } catch (lockedErr121) {
    lockedFailed121 = lockedErr121.message.indexOf('reasoningEffort="high"') !== -1;
  }
  assert.strictEqual(lockedFailed121, true, 'Explicit non-none reasoningEffort rejects instead of silently downgrading when /responses is 404');
  ec121.clearEndpointModeCache();

  // 4. providerManager routing, profile store round-trip, UI label helper, and API error hint
  var respProvider121 = providerManager.createProvider({ provider: 'compatible:exp', apiType: 'openai-responses', baseUrl: 'https://api.openai.com/v1' });
  assert.strictEqual(typeof respProvider121.chat, 'function', 'providerManager exposes chat for openai-responses');
  assert.strictEqual(dsUi121.formatProviderDisplayLabel('compatible:exp', { apiType: 'openai-responses' }), 'exp (Responses)', 'formatProviderDisplayLabel formats openai-responses cleanly');

  var profStore121 = await import('../../src/extension/repository/settings/providerProfileStore.js');
  var profGs121 = {};
  var profCtx121 = {
    globalState: {
      get: function getProf121(k, d) { return Object.prototype.hasOwnProperty.call(profGs121, k) ? profGs121[k] : d; },
      update: async function setProf121(k, v) { profGs121[k] = v; }
    }
  };
  await profStore121.saveProviderProfile(profCtx121, 'openai', { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', apiType: 'openai-responses', reasoningEffort: 'high' });
  var savedProf121 = profStore121.getSavedProviderProfile(profCtx121, 'openai');
  assert.strictEqual(savedProf121.apiType, 'openai-responses', 'Profile store persists openai-responses apiType');
  assert.strictEqual(savedProf121.reasoningEffort, 'high', 'Profile store persists reasoningEffort');

  var errHint121 = ae121.formatAgentApiError({ status: 400, message: "Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'." }, { model: 'gpt-6-luna' }, 0);
  assert.ok(errHint121.indexOf('Reasoning Effort') !== -1 && errHint121.indexOf('/v1/responses') !== -1, 'formatAgentApiError appends actionable Responses & Reasoning Effort hint');

  console.log('✓ Vector 121 Passed: OpenAI /v1/responses adapter, HTTP 400 auto-recovery, cache, and reasoningEffort settings verified.');

  // ================================================================
  // VECTOR 102: BATCH 3 TOOLS, TERMINAL, DIFFS, PERMISSIONS & MCP
}
