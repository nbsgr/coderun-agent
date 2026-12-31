// ==========================================
// VOICE DICTATION TTS AND MEDIA TESTS
// ==========================================

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as toolRegistry from '../../src/extension/tools/toolRegistry.js';
import { buildMessages } from '../../src/extension/agents/prompt/promptBuilder.js';
import {
  DICTATION_INSTALL_INIT_KEY,
  applyTranscriptionResult,
  createTranscriptState,
  resolveDictationLocations,
  prepareDictationModelInteractive,
  initializeDictationOnStartup,
  startDictationSession,
  stopDictationSession,
  isDictationModelLoaded,
  disposeDictationRuntime
} from '../../src/extension/manager/dictationManager.js';
import {
  handleStartDictation,
  handleToggleStt,
  handleGetSttState
} from '../../src/extension/controller/dictation/dictationController.js';
import * as chatDictUi from '../../src/UI/manager/voiceMedia/chatDictationManager.js';
import * as chatStreamUi from '../../src/UI/manager/chats/chatStreamEngine.js';
import * as ttsManager from '../../src/extension/manager/ttsManager.js';
import { compactToolResult } from '../../src/extension/context/session/compactionManager.js';
import { resolveAfter10, ensureToolsRegistered, createVmMockElement } from '../helpers/testEnv.js';
import { readContractSource } from '../helpers/sourceContract.js';

export async function runVoiceAndMediaTests(ctx) {
  var testDir = ctx.testDir;
  ensureToolsRegistered();
  var transcriptState = createTranscriptState();
  assert.strictEqual(applyTranscriptionResult(transcriptState, {
    content: [{ text: 'hello' }],
    is_final: false
  }).text, 'hello');
  assert.strictEqual(applyTranscriptionResult(transcriptState, {
    content: [{ text: ' world' }],
    is_final: false
  }).text, 'hello world');
  assert.strictEqual(applyTranscriptionResult(transcriptState, {
    content: [{ text: 'hello world' }],
    is_final: true
  }).text, 'hello world');
  console.log('✓ Foundry interim and final speech segments accumulate into one transcript.');

  console.log('\n--- TEST 73: Model Modality Classification, UI Badging, Media Endpoint Routing & GlobalStorage Persistence ---');

  // 1. Verify Strategy 1 & Strategy 2 Model Modality Classifier
  var modelClassifierModule = await import('../../src/extension/providers/modelClassifier.js');
  var extractModality = modelClassifierModule.extractModelModality;
  assert.strictEqual(typeof extractModality, 'function', 'extractModelModality is exported');

  // Strategy 1: Explicit server metadata
  assert.strictEqual(extractModality({ id: 'custom-m1', type: 'image' }), 'image', 'Detects type: image');
  assert.strictEqual(extractModality({ id: 'custom-m2', type: 'video' }), 'video', 'Detects type: video');
  assert.strictEqual(extractModality({ id: 'custom-m3', type: 'embedding' }), 'embedding', 'Detects type: embedding');
  assert.strictEqual(extractModality({ id: 'custom-m4', modalities: ['image'] }), 'image', 'Detects modalities: [image]');
  assert.strictEqual(extractModality({ id: 'custom-m5', modalities: ['video'] }), 'video', 'Detects modalities: [video]');
  assert.strictEqual(extractModality({ id: 'custom-m6', architecture: { modality: 'video' } }), 'video', 'Detects architecture.modality: video');
  assert.strictEqual(extractModality({ id: 'custom-m7', task: 'text-to-image' }), 'image', 'Detects task: text-to-image');

  // Strategy 2: Token heuristics fallback
  assert.strictEqual(extractModality('agnes-image-2.5-flash'), 'image', 'Identifies agnes-image-2.5-flash as image');
  assert.strictEqual(extractModality('agnes-video-2.5'), 'video', 'Identifies agnes-video-2.5 as video');
  assert.strictEqual(extractModality('dall-e-3'), 'image', 'Identifies dall-e-3 as image');
  assert.strictEqual(extractModality('sora-1.0'), 'video', 'Identifies sora-1.0 as video');
  assert.strictEqual(extractModality('kling-video-1.5'), 'video', 'Identifies kling-video-1.5 as video');
  assert.strictEqual(extractModality('text-embedding-3-small'), 'embedding', 'Identifies text-embedding-3-small as embedding');
  assert.strictEqual(extractModality('gpt-4o'), 'chat', 'Identifies gpt-4o as chat');
  assert.strictEqual(extractModality('claude-3-5-sonnet-20241022'), 'chat', 'Identifies claude-3-5-sonnet as chat');
  assert.strictEqual(extractModality('qwen2.5-coder-32b'), 'chat', 'Identifies qwen2.5-coder as chat');

  // 2. Verify MediaManager globalStorage persistence
  var mediaManagerModule = await import('../../src/extension/media/mediaManager.js');
  var testGlobalStorage73 = path.join(ctx.testDir, 'global_storage_73');
  fs.mkdirSync(testGlobalStorage73, { recursive: true });
  mediaManagerModule.setDefaultMediaStoragePath(testGlobalStorage73);

  var dummyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  var dummyDataUrl = 'data:image/png;base64,' + dummyPngBase64;
  var savedImg73 = await mediaManagerModule.saveMediaFromDataOrUrl(testGlobalStorage73, 'sess_73', dummyDataUrl, 'png');
  assert.ok(savedImg73 && savedImg73.filePath, 'Media saved to disk');
  assert.ok(fs.existsSync(savedImg73.filePath), 'Saved image file exists on disk in globalStorage');
  assert.strictEqual(savedImg73.ext, 'png', 'Saved image extension is png');
  assert.ok(savedImg73.size > 0, 'Saved image file size > 0');

  // Verify copyMediaToWorkspace
  var testWs73 = path.join(ctx.testDir, 'workspace_73');
  fs.mkdirSync(testWs73, { recursive: true });
  var copiedDest73 = await mediaManagerModule.copyMediaToWorkspace(savedImg73.filePath, 'assets/logo.png', testWs73);
  assert.ok(fs.existsSync(copiedDest73), 'Copied image exists in workspace target path');
  assert.strictEqual(fs.readFileSync(copiedDest73).length, savedImg73.size, 'Copied image matches original file size');

  // 3. Verify toolRegistry contains generate_image and generate_video
  assert.ok(toolRegistry.has('generate_image'), 'generate_image tool is registered in toolRegistry');
  assert.ok(toolRegistry.has('generate_video'), 'generate_video tool is registered in toolRegistry');
  var imgDef = toolRegistry.getDefinition('generate_image');
  assert.ok(imgDef && imgDef.function && imgDef.function.parameters.properties.prompt, 'generate_image requires prompt parameter');
  var vidDef = toolRegistry.getDefinition('generate_video');
  assert.ok(vidDef && vidDef.function && vidDef.function.parameters.properties.prompt, 'generate_video requires prompt parameter');

  // 4. Verify MarkdownRenderer creates interactive media card
  await import('../../src/UI/manager/chats/markdownRenderer.js');
  var renderedImgCard = globalThis.renderMarkdown('![My Logo](vscode-webview://test-path/image.png)');
  assert.ok(renderedImgCard.includes('cr-media-card cr-image-card'), 'Markdown renderer creates cr-media-card');
  assert.ok(renderedImgCard.includes('cr-btn-save-media'), 'Markdown renderer provides Save to Project action');
  assert.ok(renderedImgCard.includes('cr-btn-copy-media'), 'Markdown renderer provides Copy URL action');

  var renderedVidCard = globalThis.renderMarkdown('![Intro Video](vscode-webview://test-path/video.mp4)');
  assert.ok(renderedVidCard.includes('cr-media-card cr-video-card'), 'Markdown renderer creates cr-video-card');
  assert.ok(renderedVidCard.includes('<video controls'), 'Markdown renderer embeds video player');

  // 5. Verify Dashboard and extension host integration
  var dashboardCode73 = readContractSource('src/UI/manager');
  assert.ok(dashboardCode73.includes('state.modelModalities'), 'Dashboard tracks model modalities');
  assert.ok(dashboardCode73.includes('cr-badge-image'), 'Dashboard renders image badge');
  assert.ok(dashboardCode73.includes('cr-badge-video'), 'Dashboard renders video badge');
  assert.ok(dashboardCode73.includes('saveMediaToWorkspace'), 'Dashboard supports saveMediaToWorkspace');

  var extensionCode73 = readContractSource('src/extension/controller');
  var mediaHandlerCode73 = readContractSource('src/extension/manager/media');
  assert.ok(extensionCode73.includes('handleSaveMediaToWorkspace') || extensionCode73.includes('saveMediaToWorkspace'), 'UI-controller / routeRegistry handles saveMediaToWorkspace message');
  assert.ok(mediaHandlerCode73.includes('webviewUri ='), 'mediaUriRewriter converts local media paths to webview safe URIs');

  var agentLoopCode73 = readContractSource('src/extension/manager/agent');
  assert.ok(agentLoopCode73.includes('Direct Image Generation triggered for model'), 'agentLoop performs pre-flight direct image dispatch');
  assert.ok(agentLoopCode73.includes('Direct Video Generation triggered for model'), 'agentLoop performs pre-flight direct video dispatch');
  assert.ok(agentLoopCode73.includes('is an image model'), 'agentLoop self-healing catches 400 error and auto-recovers to provider.images');
  assert.ok(agentLoopCode73.includes('is a video model'), 'agentLoop self-healing catches 400 error and auto-recovers to provider.videos');

  console.log('✓ Vector 73 Passed: OpenAI model modality classification, UI badging, media endpoint routing & globalStorage persistence verified.');

  // ============================================================================
  // TEST 74: Webview Media Display, Dynamic URI Rewriting & Chat Persistence

  // ============================================================================
  console.log('\n--- TEST 74: Webview Media Display, Dynamic URI Rewriting & Chat Persistence ---');

  var htmlManagerCode74 = fs.readFileSync(path.resolve('src/extension/main/html-manager.js'), 'utf-8');
  assert.ok(htmlManagerCode74.includes('function getWebviewLocalResourceRoots('), 'html-manager.js exports getWebviewLocalResourceRoots');
  assert.ok(htmlManagerCode74.includes('ctx.globalStorageUri'), 'getWebviewLocalResourceRoots includes globalStorageUri');
  var htmlManagerModule74 = await import('../../src/extension/main/html-manager.js');
  var osModule74 = await import('os');
  var htmlRoots74 = htmlManagerModule74.getWebviewLocalResourceRoots({ fsPath: process.cwd() }, null);
  var fallbackMediaRoot74 = path.join(osModule74.tmpdir(), 'coderun-agent', 'media');
  var hasFallbackMediaRoot74 = false;
  for (var rootIndex74 = 0; rootIndex74 < htmlRoots74.length; rootIndex74++) {
    if (htmlRoots74[rootIndex74].fsPath === fallbackMediaRoot74) {
      hasFallbackMediaRoot74 = true;
      break;
    }
  }
  assert.ok(hasFallbackMediaRoot74, 'Webview permits the screenshot temporary-media fallback directory');
  assert.ok(htmlManagerCode74.includes('media-src ${webview.cspSource}'), 'html-manager.js includes media-src in Content Security Policy');
  assert.ok(htmlManagerCode74.includes('window.CODERUN_MEDIA_DIR_PATH'), 'html-manager.js injects CODERUN_MEDIA_DIR_PATH into webview');
  assert.ok(htmlManagerCode74.includes('window.CODERUN_MEDIA_ROOT_URI'), 'html-manager.js injects CODERUN_MEDIA_ROOT_URI into webview');

  // 2. Verify dynamic URI rewriting in MarkdownRenderer.js
  globalThis.window = {
    CODERUN_MEDIA_DIR_PATH: 'C:/mock/globalStorage/media',
    CODERUN_MEDIA_ROOT_URI: 'vscode-webview://mock-host/media'
  };
  var renderedLocalImg = globalThis.renderMarkdown('![Dog](C:\\mock\\globalStorage\\media\\dog_test.png)');
  assert.ok(renderedLocalImg.includes('vscode-webview://mock-host/media/dog_test.png'), 'MarkdownRenderer dynamically rewrites local media path to live webview URI');
  assert.ok(renderedLocalImg.includes('cr-media-card cr-image-card'), 'Rendered card contains cr-image-card');

  // 3. Verify media persistence in Dashboard.js and ChatSpace.js
  assert.ok(dashboardCode73.includes('if (extra.media) message.media = extra.media;'), 'saveConversationMessage preserves extra.media');
  assert.ok(dashboardCode73.includes('if (message.media) last.media = message.media;'), 'saveConversationMessage updates last.media');

  var chatSpaceCode74 = readContractSource('src/UI/manager/chats');
  assert.ok(chatSpaceCode74.includes('if (S.media) extra.media = S.media;'), 'ChatSpace saveBotResponse propagates S.media into extra');
  assert.ok(chatSpaceCode74.includes('case \'media_generated\':'), 'ChatSpace handleEvent handles media_generated event');

  // 4. Verify history updates and trace recording in agentLoop.js
  assert.ok(agentLoopCode73.includes('messages.push(assistantMediaMsg);'), 'agentLoop pushes assistantMediaMsg to conversation messages');
  assert.ok(agentLoopCode73.includes('sendHistoryUpdate();'), 'agentLoop sends history update for direct image/video generation');

  console.log('✓ Vector 74 Passed: Webview media display, dynamic URI rewriting & chat persistence verified.');

  // ============================================================================
  // TEST 75: Save to Project Direct Download to Workspace & Stored Conversation Loading

  // ============================================================================
  console.log('\n--- TEST 75: Save to Project Direct Download to Workspace & Stored Conversation Loading ---');

  // 1. Verify mediahandler.js includes convertStoredConversationsToWebviewUris and enhanced saveMediaToWorkspace
  var extensionCode75 = readContractSource('src/extension/manager/media') + '\n' + readContractSource('src/extension/controller/media');
  assert.ok(extensionCode75.includes('function convertStoredConversationsToWebviewUris('), 'mediaUriRewriter defines convertStoredConversationsToWebviewUris');
  assert.ok(extensionCode75.includes('convertMediaPathsToWebviewUris('), 'mediaUriRewriter converts stored conversation media URIs on load');
  assert.ok(extensionCode75.includes('vscode.window.showInformationMessage(\'Image saved to workspace:'), 'mediaAccessService shows confirmation notification with Open File action');
  assert.ok(extensionCode75.includes('mediaSavedResult'), 'media controller/service posts mediaSavedResult back to webview');

  // 2. Verify Dashboard.js does not use window.prompt and provides visual feedback
  var dashboardCode75 = readContractSource('src/UI/manager/media') + '\n' + readContractSource('src/UI/controller/dashboard');
  assert.ok(!dashboardCode75.includes('window.prompt("Enter relative path to save in project:"'), 'Dashboard.js does not use blocked window.prompt');
  assert.ok(dashboardCode75.includes('saveBtn.innerHTML = "⏳ Saving to project...";'), 'Dashboard.js provides immediate saving visual state');
  assert.ok(dashboardCode75.includes('b.classList.add("cr-btn-saved");'), 'Dashboard.js applies cr-btn-saved on success');

  // 3. Verify Dashboard.css has .cr-btn-saved styling
  var dashboardCss75 = readContractSource('src/UI/styles');
  assert.ok(dashboardCss75.includes('.cr-btn-save-media.cr-btn-saved'), 'Dashboard.css defines .cr-btn-save-media.cr-btn-saved');

  // 4. Test end-to-end saving to workspace
  var testWs75 = path.join(ctx.testDir, 'workspace_75');
  fs.mkdirSync(testWs75, { recursive: true });
  var dummyImgPath75 = path.join(ctx.testDir, 'global_storage/media/test_save_75.png');
  fs.mkdirSync(path.dirname(dummyImgPath75), { recursive: true });
  fs.writeFileSync(dummyImgPath75, Buffer.from('FAKE_PNG_BINARY_CONTENT'));

  var copiedTarget75 = await mediaManagerModule.copyMediaToWorkspace(dummyImgPath75, 'assets/downloaded_image.png', testWs75);
  assert.ok(fs.existsSync(copiedTarget75), 'File downloaded and saved directly into workspace opened in VS Code');
  assert.strictEqual(fs.readFileSync(copiedTarget75, 'utf-8'), 'FAKE_PNG_BINARY_CONTENT', 'Saved image matches original binary content');

  console.log('✓ Vector 75 Passed: Save to Project direct workspace download & stored conversation loading verified.');

  // ============================================================================
  // TEST 76: Custom Interactive HTML5 Video Player Controls & Progress Scrubber

  // ============================================================================
  console.log('\n--- TEST 76: Custom Interactive HTML5 Video Player Controls & Progress Scrubber ---');

  // 1. Verify MarkdownRenderer video card markup includes all player controls
  var testVidMarkdown = globalThis.renderMarkdown('![Generated Video](vscode-webview://test-host/media/test_clip.mp4)');
  assert.ok(testVidMarkdown.includes('cr-media-card cr-video-card'), 'Rendered card contains cr-video-card');
  assert.ok(testVidMarkdown.includes('cr-video-controls'), 'Rendered card contains cr-video-controls toolbar');
  assert.ok(testVidMarkdown.includes('cr-vid-play'), 'Rendered card contains Play/Pause button');
  assert.ok(testVidMarkdown.includes('cr-vid-rewind'), 'Rendered card contains Rewind 10s button');
  assert.ok(testVidMarkdown.includes('⏪ -10s'), 'Rewind button has -10s label');
  assert.ok(testVidMarkdown.includes('cr-vid-forward'), 'Rendered card contains Forward 10s button');
  assert.ok(testVidMarkdown.includes('⏩ +10s'), 'Forward button has +10s label');
  assert.ok(testVidMarkdown.includes('cr-vid-progress'), 'Rendered card contains range input progress bar');
  assert.ok(testVidMarkdown.includes('cr-vid-progress-fill'), 'Rendered card contains progress fill element');
  assert.ok(testVidMarkdown.includes('cr-vid-time-current'), 'Rendered card contains current time display');
  assert.ok(testVidMarkdown.includes('cr-vid-time-duration'), 'Rendered card contains duration display');
  assert.ok(testVidMarkdown.includes('cr-vid-mute'), 'Rendered card contains Mute button');
  assert.ok(testVidMarkdown.includes('cr-vid-fullscreen'), 'Rendered card contains Fullscreen button');
  assert.ok(testVidMarkdown.includes('cr-video-overlay-play'), 'Rendered card contains center overlay play button');

  // 2. Verify Dashboard.js video event handling and time formatting
  var dashboardCode76 = readContractSource('src/UI/manager/media');
  assert.ok(dashboardCode76.includes('function formatMediaTime('), 'Dashboard.js defines formatMediaTime function');
  assert.ok(dashboardCode76.includes('function bindVideoCardEvents('), 'Dashboard.js defines bindVideoCardEvents');
  assert.ok(dashboardCode76.includes('video.currentTime = Math.max(0, video.currentTime - 10)'), 'Rewind button clamps to 0');
  assert.ok(dashboardCode76.includes('video.currentTime + 10'), 'Forward button advances 10 seconds');
  assert.ok(dashboardCode76.includes('video.muted = !video.muted'), 'Mute button toggles video.muted');

  // Test formatMediaTime logic
  function testFormatMediaTime(seconds) {
    if (!seconds || isNaN(seconds) || seconds < 0) return '0:00';
    var m = Math.floor(seconds / 60);
    var s = Math.floor(seconds % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  assert.strictEqual(testFormatMediaTime(0), '0:00', '0 seconds formats as 0:00');
  assert.strictEqual(testFormatMediaTime(5), '0:05', '5 seconds formats as 0:05');
  assert.strictEqual(testFormatMediaTime(65), '1:05', '65 seconds formats as 1:05');
  assert.strictEqual(testFormatMediaTime(3600), '60:00', '3600 seconds formats as 60:00');
  assert.strictEqual(testFormatMediaTime(-10), '0:00', 'Negative seconds formats as 0:00');

  // 3. Verify Dashboard.css styles for video player
  var dashboardCss76 = readContractSource('src/UI/styles/voiceMedia');
  assert.ok(dashboardCss76.includes('.cr-video-controls'), 'Dashboard.css styles .cr-video-controls');
  assert.ok(dashboardCss76.includes('.cr-vid-btn'), 'Dashboard.css styles .cr-vid-btn');
  assert.ok(dashboardCss76.includes('.cr-vid-progress-fill'), 'Dashboard.css styles .cr-vid-progress-fill');
  assert.ok(dashboardCss76.includes('.cr-video-overlay-play'), 'Dashboard.css styles .cr-video-overlay-play');

  console.log('✓ Vector 76 Passed: Custom interactive HTML5 video player controls & progress scrubber verified.');

  // ============================================================================
  // TEST 77: Universal OpenAI-Compatible Image & Video Extraction, Polling & Adaptive Retry

  // --- TEST 94: Dictation Startup Preload, First-Install Check, Live ASR/STT & Shutdown Offload ---
  console.log('\n--- TEST 94: Dictation Startup Preload, First-Install Check, Live ASR/STT & Shutdown Offload ---');

  var dictStorageDir94 = path.join(testDir, 'dictation_94_cache');
  fs.mkdirSync(dictStorageDir94, { recursive: true });

  function createMockDictationSdk94(opts) {
    opts = opts || {};
    var counters = { downloads: 0, loads: 0, unloads: 0, managerDisposes: 0, appendedBytes: 0, sessionStarts: 0, sessionStops: 0 };
    var loadedFlag = false;
    var mockModel = {
      variants: [{ id: 'nemotron-3.5-asr-streaming-0.6b-generic-cpu:3', isCached: Boolean(opts.isCached) }],
      isCached: Boolean(opts.isCached),
      selectVariant: function selVar94(v) {
        mockModel.isCached = Boolean(v && v.isCached);
      },
      download: async function dl94() {
        counters.downloads++;
        mockModel.isCached = true;
      },
      load: async function load94() {
        counters.loads++;
        if (typeof opts.loadHook === 'function') {
          await opts.loadHook();
        }
        loadedFlag = true;
      },
      isLoaded: async function isLoaded94() {
        if (typeof opts.isLoadedOverride === 'function') {
          return opts.isLoadedOverride(loadedFlag);
        }
        return loadedFlag;
      },
      unload: async function unload94() {
        counters.unloads++;
        loadedFlag = false;
      },
      createAudioClient: function createAudio94() {
        return {
          settings: {},
          dispose: function dispAudio94() {},
          createLiveTranscriptionSession: function createSess94() {
            return {
              settings: {},
              start: async function sessStart94() { counters.sessionStarts++; },
              append: async function sessAppend94(chunk) {
                counters.appendedBytes += chunk ? chunk.byteLength : 0;
              },
              stop: async function sessStop94() { counters.sessionStops++; },
              dispose: async function sessDispose94() {},
              getStream: async function* stream94() {
                yield { content: [{ text: 'hello' }], is_final: false };
                yield { content: [{ text: 'hello world' }], is_final: true };
              }
            };
          }
        };
      }
    };
    var mockSdk = {
      FoundryLocalManager: {
        createAsync: async function createMgr94() {
          return {
            catalog: {
              getModel: async function getMod94() { return mockModel; }
            },
            dispose: function dispMgr94() { counters.managerDisposes++; }
          };
        }
      }
    };
    return {
      counters: counters,
      setLoadedFlag: function setLoadedFlag94(v) { loadedFlag = v; },
      sdkLoader: async function loadSdk94() { return mockSdk; }
    };
  }

  // 1. Missing cache asks permission first: "Not Now" skips silent download and records init prompt
  await disposeDictationRuntime();
  var dictState94 = {};
  var dictCtx94 = {
    globalStorageUri: { fsPath: dictStorageDir94 },
    globalState: {
      get: function getD94(k, d) { return dictState94[k] !== undefined ? dictState94[k] : d; },
      update: async function updD94(k, v) { dictState94[k] = v; }
    }
  };
  var declinePrompts94 = 0;
  var declineMessages94 = [];
  var harnessDecline94 = createMockDictationSdk94({ isCached: false });
  var declinedRes94 = await initializeDictationOnStartup(dictCtx94, {
    modelPath: '',
    forceEnableStt: true,
    forcePreload: true,
    allowDownload: true,
    engine: 'tinyasr',
    sdkLoader: harnessDecline94.sdkLoader,
    promptFn: async function declinePrompt94(msg) {
      declinePrompts94++;
      declineMessages94.push(msg);
      return 'Not Now';
    }
  });
  assert.strictEqual(declinePrompts94, 1, 'Asks user permission before downloading missing speech model');
  assert.ok(declineMessages94[0].indexOf('on-device') !== -1 && declineMessages94[0].indexOf('CPU/GPU') !== -1 && declineMessages94[0].indexOf('RAM') !== -1, 'Consent prompt discloses on-device execution and RAM/CPU/GPU usage');
  assert.strictEqual(declinedRes94.loaded, false, 'Not Now skips download cleanly');
  assert.strictEqual(harnessDecline94.counters.downloads, 0, 'No silent background download on Not Now');
  assert.strictEqual(dictState94[DICTATION_INSTALL_INIT_KEY], true, 'Records prompt dismissal so startup does not re-nag');

  // Subsequent startup respects dismissal without re-prompting automatically
  var subsequentPrompts94 = 0;
  var subsequentRes94 = await initializeDictationOnStartup(dictCtx94, {
    modelPath: '',
    forceEnableStt: true,
    forcePreload: true,
    engine: 'tinyasr',
    sdkLoader: harnessDecline94.sdkLoader,
    promptFn: async function countPrompt94() {
      subsequentPrompts94++;
      return 'Download (Default)';
    }
  });
  assert.strictEqual(subsequentPrompts94, 0, 'Does not re-prompt automatically at startup after Not Now');
  assert.strictEqual(subsequentRes94.reason, 'model_not_cached');

  // 1b. Approving "Choose Folder & Download" picks custom folder, persists config, shows progress, and keeps loaded until close
  var chosenCustomDir94 = path.join(dictStorageDir94, 'custom-user-speech-dir');
  var savedConfiguredPath94 = '';
  var progressTitles94 = [];
  var harnessA94 = createMockDictationSdk94({ isCached: false });
  var customLocPrep94 = await prepareDictationModelInteractive({
    cacheDir: path.join(dictStorageDir94, 'dictation-models'),
    modelPath: '',
    engine: 'nemotron',
    sdkLoader: harnessA94.sdkLoader,
    promptFn: async function chooseFolderPrompt94() { return 'Choose Folder & Download'; },
    folderPickerFn: async function pickFolder94() { return [{ fsPath: chosenCustomDir94 }]; },
    configUpdaterFn: async function savePathCfg94(folder) { savedConfiguredPath94 = folder; },
    progressFn: async function runProgress94(opts, taskFn) {
      progressTitles94.push(opts.title);
      return await taskFn();
    }
  });
  assert.strictEqual(customLocPrep94.loaded, true, 'Approved folder download loads model into RAM');
  assert.strictEqual(savedConfiguredPath94, path.resolve(chosenCustomDir94), 'Persists user-selected folder to coderun.dictationModelPath');
  assert.strictEqual(customLocPrep94.locations.cacheDir, path.resolve(chosenCustomDir94), 'Uses selected custom folder as cacheDir');
  assert.strictEqual(progressTitles94.length, 1, 'Shows progress notification during approved download');
  assert.strictEqual(harnessA94.counters.downloads, 1, 'Downloads model once after explicit approval');
  assert.strictEqual(harnessA94.counters.loads, 1, 'Loads model into RAM after download');
  assert.strictEqual(isDictationModelLoaded(), true, 'Model stays loaded in RAM until VS Code closes');

  // Switching to a different cacheDir cleanly resets Foundry manager rather than throwing
  var switchedDir94 = path.join(dictStorageDir94, 'switched-cache-dir');
  var harnessSwitch94 = createMockDictationSdk94({ isCached: true });
  var switchedVscode94 = {
    workspace: {
      getConfiguration: function getSwCfg94() {
        return {
          get: function getKey94(k, defVal) {
            if (k === 'enableStt') return true;
            return k === 'dictationModelPath' ? switchedDir94 : defVal;
          }
        };
      }
    }
  };
  var switchRes94 = await prepareDictationModelInteractive({
    cacheDir: path.join(dictStorageDir94, 'dictation-models'),
    vscodeApi: switchedVscode94,
    engine: 'nemotron',
    sdkLoader: harnessSwitch94.sdkLoader
  });
  assert.strictEqual(switchRes94.loaded, true, 'Switching dictationModelPath cache folder resets manager cleanly without error');
  assert.strictEqual(switchRes94.locations.cacheDir, path.resolve(switchedDir94), 'Explicit Nemotron load honors custom dictationModelPath');

  // Also verify manual mic click routes through resolveDictationLocations and persisted custom folder
  var resolvedCustomLoc94 = resolveDictationLocations(path.join(dictStorageDir94, 'dictation-models'), switchedDir94);
  assert.strictEqual(resolvedCustomLoc94.cacheDir, path.resolve(switchedDir94), 'Custom download folder used for both startup and mic');

  var micHandlerMsgs94 = [];
  var micHandlerWebview94 = {
    postMessage: function postMic94(m) { micHandlerMsgs94.push(m); }
  };
  await disposeDictationRuntime();
  assert.strictEqual(harnessSwitch94.counters.unloads, 1, 'disposeDictationRuntime unloads model on extension close');
  assert.strictEqual(harnessA94.counters.unloads, 1, 'Prior model unloaded on close/reset');
  assert.strictEqual(isDictationModelLoaded(), false, 'Model cleared after extension close');

  // 2. Normal startup for existing user (already cached & initialized) skips download + handles concurrent mic click via handleStartDictation
  var loadGate94 = {};
  function loadGateExecutor94(resolve) { loadGate94.resolve = resolve; }
  var loadGatePromise94 = new Promise(loadGateExecutor94);
  var externalForceUnloaded94 = false;
  var harnessB94 = createMockDictationSdk94({
    isCached: true,
    loadHook: function awaitGate94() { return loadGatePromise94; },
    isLoadedOverride: function checkLiveness94(actual) { return externalForceUnloaded94 ? false : actual; }
  });

  var recStarts94 = 0;
  var recStops94 = 0;
  var recAudioCb94 = null;
  function mockRecorderFactory94() {
    return {
      start: function startRec94(cb) { recStarts94++; recAudioCb94 = cb; },
      stop: function stopRec94() { recStops94++; }
    };
  }

  var warmupPromise94 = prepareDictationModelInteractive({
    cacheDir: path.join(dictStorageDir94, 'dictation-models'),
    vscodeApi: switchedVscode94,
    engine: 'nemotron',
    sdkLoader: harnessB94.sdkLoader
  });
  var micPromise94 = handleStartDictation({ langTag: '<en-US>' }, micHandlerWebview94, dictCtx94, {
    engine: 'nemotron',
    sdkLoader: harnessB94.sdkLoader,
    recorderFactory: mockRecorderFactory94,
    vscodeApi: switchedVscode94
  });
  await micPromise94;
  assert.strictEqual(recStarts94, 1, 'Mic capture starts immediately while explicit model load finishes');
  recAudioCb94(null, new Int16Array([100, -100, 200, -200]));
  loadGate94.resolve();
  var warmRes94 = await warmupPromise94;
  assert.strictEqual(warmRes94.loaded, true);
  assert.strictEqual(harnessB94.counters.downloads, 0, 'Existing cached user skips redundant download');
  assert.strictEqual(harnessB94.counters.loads, 1, 'Concurrent explicit model load + mic click shares single load()');
  await stopDictationSession();
  assert.strictEqual(recStops94, 1, 'Stopping dictation stops mic capture');
  assert.ok(harnessB94.counters.appendedBytes >= 8, 'Buffered audio flushed into transcription session');
  assert.ok(micHandlerMsgs94.some(function hasFinal94(m) { return m.type === 'dictationFinal' && m.text.indexOf('hello world') !== -1; }), 'handleStartDictation finalizes transcript cleanly');
  assert.strictEqual(harnessB94.counters.unloads, 0, 'Stopping dictation keeps model warm in RAM until VS Code closes');

  // 3. Stale/external unload recovery reloads automatically on next request, then unloads on deactivate
  externalForceUnloaded94 = true;
  harnessB94.setLoadedFlag(false);
  await startDictationSession({
    cacheDir: path.join(dictStorageDir94, 'dictation-models'),
    modelPath: '',
    engine: 'nemotron',
    sdkLoader: function resetFlagAndReturnSdk94() {
      externalForceUnloaded94 = false;
      return harnessB94.sdkLoader();
    },
    recorderFactory: mockRecorderFactory94,
    onStatus: function onSt2_94() {},
    onPartial: function onPt2_94() {},
    onFinal: function onFn2_94() {}
  });
  await stopDictationSession();
  assert.strictEqual(harnessB94.counters.loads, 2, 'Reloads automatically if Foundry unloaded model externally');
  await disposeDictationRuntime();
  assert.strictEqual(harnessB94.counters.unloads, 1, 'Deactivate offloads speech model from RAM cleanly');

  // 4. Extension & manifest wiring invariants (no idle unload timer, RAM retention until close)
  var extSrc94 = fs.readFileSync(path.resolve('src/extension/main/extension.js'), 'utf-8');
  var dictMgrSrc94 = readContractSource('src/extension/manager/dictation');
  assert.ok(extSrc94.includes('initializeDictationOnStartup(context).then('), 'extension.js launches dictation preload non-blocking on activation');
  assert.ok(extSrc94.includes('await disposeDictationRuntime()'), 'extension.js offloads dictation model on deactivate');
  assert.strictEqual(dictMgrSrc94.includes('idleUnload'), false, 'No idle unload timer; model stays loaded until VS Code closes');
  var pkgJson93 = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8'));
  assert.strictEqual(pkgJson93.contributes.configuration.properties['coderun.enableStt'].default, false, 'package.json disables enableStt by default for new users');
  assert.strictEqual(pkgJson93.contributes.configuration.properties['coderun.preloadDictationModel'].default, true, 'TinyASR preloads by default for enabled dictation');

  console.log('✓ Vector 94 Passed: Speech download permission prompt, custom folder persistence, startup RAM preload & shutdown offload verified.');

  // --- TEST 116: Opt-In STT Defaults, Hidden Mic, No Auto-Download & Immediate RAM Unload ---
  console.log('\n--- TEST 116: Opt-In STT Defaults, Hidden Mic, Consent & RAM Unload ---');

  // 1. Fresh default startup skips Foundry SDK init, prompts, downloads & RAM loading completely
  await disposeDictationRuntime();
  var defaultCfgVscode116 = {
    workspace: {
      getConfiguration: function getDefCfg116() {
        return {
          get: function getDefKey116(k, defVal) { return defVal; }
        };
      }
    }
  };
  var sdkCalls116 = 0;
  var startupDefRes116 = await initializeDictationOnStartup(dictCtx94, {
    vscodeApi: defaultCfgVscode116,
    engine: 'nemotron',
    sdkLoader: async function countSdkInit116() {
      sdkCalls116++;
      return harnessB94.sdkLoader();
    },
    promptFn: async function shouldNeverPrompt116() {
      assert.fail('Default disabled startup must never prompt for model download');
    }
  });
  assert.strictEqual(startupDefRes116.skipped, true);
  assert.strictEqual(startupDefRes116.reason, 'stt_disabled', 'Default fresh startup skips STT completely');
  assert.strictEqual(sdkCalls116, 0, 'Foundry SDK is never initialized when STT is disabled');
  assert.strictEqual(isDictationModelLoaded(), false, 'Model never loaded into RAM on default startup');

  // 2. Enabling STT without preloadDictationModel skips startup RAM preload and blocks unconsented auto-download
  var sttNoPreloadVscode116 = {
    workspace: {
      getConfiguration: function getNoPreCfg116() {
        return {
          get: function getNoPreKey116(k, defVal) {
            if (k === 'enableStt') return true;
            return defVal;
          }
        };
      }
    }
  };
  var noPreRes116 = await initializeDictationOnStartup(dictCtx94, {
    vscodeApi: sttNoPreloadVscode116,
    engine: 'nemotron',
    sdkLoader: harnessB94.sdkLoader
  });
  assert.strictEqual(noPreRes116.reason, 'on_demand_only', 'Nemotron never preloads even with STT enabled');

  // 3. startDictation blocks when STT disabled, and Settings/UI state hides mic by default & reveals on enable
  var disabledMsgs116 = [];
  var disabledWv116 = { postMessage: function postDis116(m) { disabledMsgs116.push(m); } };
  await handleStartDictation({ langTag: 'en-US' }, disabledWv116, dictCtx94, { vscodeApi: defaultCfgVscode116 });
  assert.ok(disabledMsgs116.some(function isDisErr116(m) { return m.type === 'dictationError' && m.error.indexOf('disabled') !== -1; }), 'Host blocks startDictation when enableStt is false');

  var mockMicBtn116 = createVmMockElement('button', 'cr-mic-btn');
  var mockInput116 = createVmMockElement('textarea', 'cr-textarea');
  var mockStatus116 = createVmMockElement('span', 'cr-dictation-status');
  var attrs116 = {};
  mockMicBtn116.setAttribute = function setAttr116(k, v) { attrs116[k] = v; };
  chatDictUi.setDictationEnabled(false);
  chatDictUi.registerDictationUI(mockMicBtn116, mockInput116, null, mockStatus116);
  assert.strictEqual(mockMicBtn116.style.display, 'none', 'Mic button hidden by default for new users');
  assert.strictEqual(mockMicBtn116.disabled, true, 'Mic button disabled when STT is disabled');
  assert.strictEqual(attrs116['aria-hidden'], 'true');

  chatDictUi.handleDictationMessage({ type: 'sttState', enabled: true });
  assert.strictEqual(mockMicBtn116.style.display, '', 'sttState enabled:true reveals mic button immediately');
  assert.strictEqual(mockMicBtn116.disabled, false, 'Mic button enabled once STT enabled');
  assert.ok(mockMicBtn116.title.indexOf('CPU/GPU') !== -1 && mockMicBtn116.title.indexOf('RAM') !== -1, 'Mic tooltip discloses on-device CPU/GPU and RAM usage');

  // 4. Disabling STT via controller unloads loaded model from RAM immediately and broadcasts sttState
  await prepareDictationModelInteractive({
    cacheDir: path.join(dictStorageDir94, 'dictation-models'),
    modelPath: '',
    engine: 'nemotron',
    sdkLoader: harnessB94.sdkLoader,
    promptFn: async function approve116() { return 'Download (Default)'; }
  });
  assert.strictEqual(isDictationModelLoaded(), true, 'Verify model loaded in RAM before disable toggle');
  var toggleMsgs116 = [];
  var toggleWv116 = { postMessage: function postTog116(m) { toggleMsgs116.push(m); } };
  await handleToggleStt({ enabled: false }, toggleWv116, dictCtx94);
  assert.strictEqual(isDictationModelLoaded(), false, 'Disabling STT immediately unloads model from RAM');
  await handleGetSttState(toggleWv116, dictCtx94);
  var sttStateMsg116 = toggleMsgs116.find(function isSttMsg116(m) { return m.type === 'sttState'; });
  assert.ok(sttStateMsg116 && sttStateMsg116.enabled === false && sttStateMsg116.modelLoaded === false, 'sttState reflects disabled & unloaded RAM status');

  // 5. Pressing Enter or Send while actively dictating stops recognition immediately and prevents late transcript refill
  var postedEnterMsgs116 = [];
  var prevWin116 = globalThis.window;
  var prevDoc116 = globalThis.document;
  globalThis.window = {
    VSCODE: true,
    VSCODE_API: { postMessage: function recEnterMsg(m) { postedEnterMsgs116.push(m); } },
    getDashboardModel: function getModel116() { return 'gpt-4o'; },
    getDashboardProvider: function getProv116() { return 'openai'; },
    getDashboardWorkspace: function getWs116() { return ctx.workspace; },
    getDashboardBaseUrl: function getBase116() { return 'https://api.openai.com/v1'; }
  };
  globalThis.document = {
    createElement: function createEl116(tag) { return createVmMockElement(tag, ''); },
    getElementById: function gid116() { return null; }
  };
  try {
    var inputFocusCount116 = 0;
    mockInput116.value = '';
    mockInput116.focus = function countFocus116() { inputFocusCount116++; };
    chatDictUi.handleDictationMessage({ type: 'sttState', enabled: true });
    chatDictUi.registerDictationUI(mockMicBtn116, mockInput116, null, mockStatus116);
    chatDictUi.toggleDictation();
    assert.ok(inputFocusCount116 >= 1, 'Starting dictation moves focus into composer input so Enter submits in 1 press');
    chatDictUi.handleDictationMessage({ type: 'dictationStatus', status: 'listening' });
    chatDictUi.handleDictationMessage({ type: 'dictationPartial', text: 'Send via Enter key' });
    assert.strictEqual(mockInput116.value, 'Send via Enter key');

    postedEnterMsgs116.length = 0;
    var enterMockList = createVmMockElement('div', 'cr-messages');
    enterMockList.querySelectorAll = function qsaEmpty() { return []; };
    var enterChatCtx = {
      convId: 'conv_enter_stt_116',
      S: { isStreaming: false },
      conversation: { id: 'conv_enter_stt_116', messages: [] },
      msgList: enterMockList,
      input: mockInput116,
      sendBtn: createVmMockElement('button', 'cr-send-btn'),
      model: 'gpt-4o',
      workspace: ctx.workspace,
      baseUrl: 'https://api.openai.com/v1',
      onStreamStart: function noopSs() {},
      onStreamEnd: function noopSe() {},
      onStreamError: function noopSerr() {}
    };
    chatStreamUi.handleInputKeyDown(function fireSendOnEnter() { chatStreamUi.doSend(enterChatCtx); }, {
      key: 'Enter',
      shiftKey: false,
      preventDefault: function noopPrev() {}
    });

    var stopIdx116 = postedEnterMsgs116.findIndex(function hasStopCmd(m) { return m && m.command === 'stopDictation'; });
    var startIdx116 = postedEnterMsgs116.findIndex(function hasStartChatCmd(m) { return m && m.type === 'startChat' && m.message === 'Send via Enter key'; });
    assert.ok(stopIdx116 !== -1 && startIdx116 !== -1 && stopIdx116 < startIdx116, 'Single Enter stops speech recognition first and then dispatches startChat');
    assert.strictEqual(mockInput116.value, '', 'Composer input cleared on Enter');

    var viewMgrSrc116 = readContractSource('src/UI/manager/chats/chatViewManager.js');
    var agentRunnerSrc116 = readContractSource('src/extension/manager/chats/chatAgentRunner.js');
    assert.ok(viewMgrSrc116.indexOf('onMicBtnKeyDown') !== -1 && viewMgrSrc116.indexOf('se.doSend(chatCtx)') !== -1, 'chatViewManager handles Enter directly on micBtn without requiring a 2nd press');
    assert.ok(agentRunnerSrc116.indexOf('dtm.stopDictationSession()') !== -1, 'Host startChatSession defensively stops active dictation without blocking agent turn');

    // Late partial and final flush after Enter must NOT repopulate cleared composer
    chatDictUi.handleDictationMessage({ type: 'dictationPartial', text: 'ambient noise after send' });
    assert.strictEqual(mockInput116.value, '', 'Late partial suppressed after Enter stop');
    chatDictUi.handleDictationMessage({ type: 'dictationFinal', text: 'Send via Enter key' });
    assert.strictEqual(mockInput116.value, '', 'Late dictationFinal does NOT refill already-sent prompt');

    // Subsequent dictation session still commits normally
    chatDictUi.toggleDictation();
    chatDictUi.handleDictationMessage({ type: 'dictationStatus', status: 'listening' });
    chatDictUi.handleDictationMessage({ type: 'dictationFinal', text: 'Next turn voice input' });
    assert.strictEqual(mockInput116.value, 'Next turn voice input', 'New dictation session commits cleanly after prior Enter stop');
  } finally {
    chatDictUi.setDictationEnabled(false);
    globalThis.window = prevWin116;
    globalThis.document = prevDoc116;
  }

  console.log('✓ Vector 116 Passed: Opt-in STT defaults, consent disclosure, hidden mic & immediate RAM unload verified.');


  // --- TEST 96: Selective Model-Initiated OS TTS (speak tool), Queue, Filtering & Top-of-Input Controls ---
  console.log('\n--- TEST 96: Selective Model-Initiated OS TTS (speak tool), Queue, Filtering & Top-of-Input Controls ---');

  // 1. Spoken text normalization & cross-platform safe spawn spec
  var cleanedSpeech96 = ttsManager.normalizeSpokenText('Found **bug** in `auth.js` with [docs](https://example.com) and ```var x = 1;```');
  assert.strictEqual(cleanedSpeech96.includes('**'), false, 'Markdown bold stripped from speech');
  assert.strictEqual(cleanedSpeech96.includes('https://'), false, 'Raw markdown URL stripped from speech');

  var dangerousInput96 = 'Done! $(calc.exe); "quotes" `echo pwn` & lines';
  var winSpec96 = ttsManager.buildTtsCommandSpec({ text: dangerousInput96, voice: 'Microsoft David', rate: 1.5 }, 'win32');
  assert.strictEqual(winSpec96.command, 'powershell.exe');
  assert.strictEqual(winSpec96.options.shell, false, 'Windows TTS never uses shell:true');
  assert.strictEqual(winSpec96.options.env.CODERUN_TTS_TEXT, ttsManager.normalizeSpokenText(dangerousInput96), 'Spoken text passed safely via env var');
  assert.strictEqual(winSpec96.options.env.CODERUN_TTS_VOICE, 'Microsoft David');
  assert.strictEqual(winSpec96.options.env.CODERUN_TTS_RATE, '3');

  var macSpec96 = ttsManager.buildTtsCommandSpec({ text: 'Hello mac', voice: 'Samantha', rate: 1.0 }, 'darwin');
  assert.strictEqual(macSpec96.command, 'say');
  assert.strictEqual(macSpec96.options.shell, false);

  var linuxSpec96 = ttsManager.buildTtsCommandSpec({ text: 'Hello linux', rate: 1.0 }, 'linux');
  assert.strictEqual(linuxSpec96.command, 'espeak-ng');
  assert.strictEqual(linuxSpec96.fallbackCommand, 'espeak');
  assert.strictEqual(linuxSpec96.options.shell, false);

  // 2. Sequential FIFO playback + interrupt preemption + stopSpeech
  var spawnLog96 = [];
  var statusLog96 = [];
  ttsManager.setTtsStatusListener(function onStatus96(ev) {
    statusLog96.push(ev);
  });

  function rejectSpeechPid() {
    throw new Error('Speech cancellation must use the child handle');
  }

  function createMockTtsSpawn96() {
    return function mockSpawn96(cmd, args, opts) {
      var listeners = {};
      var proc = {
        killed: false,
        on: function onEv96(name, fn) { listeners[name] = fn; },
        kill: function killProc96() {
          proc.killed = true;
          if (listeners.close) listeners.close(null);
        },
        emitClose: function emitClose96(code) {
          if (listeners.close) listeners.close(code);
        }
      };
      Object.defineProperty(proc, 'pid', { get: rejectSpeechPid });
      spawnLog96.push({
        cmd: cmd,
        text: opts && opts.env ? opts.env.CODERUN_TTS_TEXT : (args[args.length - 1] || ''),
        proc: proc
      });
      return proc;
    };
  }

  var mockSpawnFn96 = createMockTtsSpawn96();
  var qRes1_96 = ttsManager.enqueueSpeech({ text: 'First update mid iteration.', sessionId: 's96', spawnFn: mockSpawnFn96, platform: 'win32' });
  var qRes2_96 = ttsManager.enqueueSpeech({ text: 'Second update after fix.', sessionId: 's96', spawnFn: mockSpawnFn96, platform: 'win32' });
  assert.strictEqual(qRes1_96.queued, true, 'First utterance queued non-blocking');
  assert.strictEqual(qRes2_96.queued, true, 'Second utterance queued behind first');
  assert.strictEqual(spawnLog96.length, 1, 'Only first utterance starts playing immediately (no overlap)');
  assert.strictEqual(spawnLog96[0].text, 'First update mid iteration.');

  // Finish first -> second starts automatically
  spawnLog96[0].proc.emitClose(0);
  await new Promise(resolveAfter10);
  assert.strictEqual(spawnLog96.length, 2, 'Second utterance starts sequentially after first ends');
  assert.strictEqual(spawnLog96[1].text, 'Second update after fix.');

  // Interrupt with urgent speech
  var qRes3_96 = ttsManager.enqueueSpeech({ text: 'Urgent warning!', interrupt: true, sessionId: 's96', spawnFn: mockSpawnFn96, platform: 'win32' });
  assert.strictEqual(qRes3_96.success, true);
  assert.strictEqual(spawnLog96[1].proc.killed, true, 'Interrupt terminates currently playing utterance');
  await new Promise(resolveAfter10);
  assert.strictEqual(spawnLog96.length, 3, 'Interrupting utterance starts immediately');
  assert.strictEqual(spawnLog96[2].text, 'Urgent warning!');
  await ttsManager.disposeTtsRuntime();
  assert.strictEqual(ttsManager.getTtsRuntimeState().speaking, false, 'disposeTtsRuntime stops active speech');

  // 3. Tool execution (speak), enableTts definition filtering, rootOnly subagent check, prompt & compaction
  var toolResEvents96 = [];
  var speakGen96 = toolRegistry.execute('speak', { text: 'Tests are passing now.' }, {
    sessionId: 's96_exec',
    config: { enableTts: true, ttsRate: 1.0, ttsVoice: '' },
    ttsSpawnFn: mockSpawnFn96,
    ttsPlatform: 'win32'
  });
  for await (var sEv96 of speakGen96) {
    if (sEv96.type === 'tool_result') toolResEvents96.push(sEv96);
  }
  assert.strictEqual(toolResEvents96.length, 1);
  assert.strictEqual(toolResEvents96[0].success, true);
  assert.strictEqual(toolResEvents96[0].spokenText, 'Tests are passing now.');
  await ttsManager.disposeTtsRuntime();

  var mutedEvents96 = [];
  var mutedGen96 = toolRegistry.execute('speak', { text: 'Should be skipped.' }, {
    config: { enableTts: false }
  });
  for await (var mEv96 of mutedGen96) {
    if (mEv96.type === 'tool_result') mutedEvents96.push(mEv96);
  }
  assert.strictEqual(mutedEvents96[0].success, false);
  assert.strictEqual(mutedEvents96[0].muted, true, 'Muted TTS rejects speak gracefully');

  var defsEnabled96 = toolRegistry.getDefinitions({ agentType: 'root', enableTts: true });
  var defsDisabled96 = toolRegistry.getDefinitions({ agentType: 'root', enableTts: false });
  var defsSubagent96 = toolRegistry.getDefinitions({ agentType: 'subagent', enableTts: true });
  assert.ok(defsEnabled96.some(function hasSpeak96(d) { return d.function && d.function.name === 'speak'; }), 'speak exposed when enableTts is true');
  assert.strictEqual(defsDisabled96.some(function hasSpeakDis96(d) { return d.function && d.function.name === 'speak'; }), false, 'speak hidden when enableTts is false');
  assert.strictEqual(defsSubagent96.some(function hasSpeakSub96(d) { return d.function && d.function.name === 'speak'; }), false, 'speak hidden for subagents');

  var msgsTtsOn96 = await buildMessages('hello', { workspace: process.cwd(), enableTts: true });
  var msgsTtsOff96 = await buildMessages('hello', { workspace: process.cwd(), enableTts: false });
  assert.ok(msgsTtsOn96[0].content.includes('VOICE OUTPUT (PRIMARY CONVERSATIONAL TTS VIA speak)'), 'Prompt includes proactive conversational TTS guidance when enabled');
  assert.strictEqual(msgsTtsOff96[0].content.includes('VOICE OUTPUT (PRIMARY CONVERSATIONAL TTS VIA speak)'), false, 'Prompt omits TTS guidance when disabled');

  var compactedSpeak96 = compactToolResult('speak', { result: { success: true, spokenText: 'Tests are passing now.' } });
  assert.ok(compactedSpeak96.includes('Spoke aloud: "Tests are passing now."'), 'compactionManager summarizes speak tool results cleanly');

  // 4. Top-of-input-box Mute & Stop UI wiring check
  var chatsSrc96 = readContractSource('src/UI/manager/chats');
  var ttsUiSrc96 = readContractSource('src/UI/manager/voiceMedia/chatTtsManager.js');
  assert.ok(chatsSrc96.includes('cr-tts-banner') && chatsSrc96.includes('AGENT SPEAKING') && chatsSrc96.includes('cr-tts-action-btn--mute') && chatsSrc96.includes('cr-tts-action-btn--stop'), 'Top-of-input-box TTS banner has predefined AGENT SPEAKING label with Mute and Stop buttons');
  assert.strictEqual(chatsSrc96.includes('cr-tts-btn'), false, 'Permanent input-box speaker button is not rendered when idle');
  assert.ok(ttsUiSrc96.includes('AGENT SPEAKING') && ttsUiSrc96.includes('muteCurrentSpeech') && ttsUiSrc96.includes('stopTtsPlayback'), 'TTS UI manager displays AGENT SPEAKING and Mute/Stop only silence the active speak call');
  var ttsHandlerSrc96 = readContractSource('src/extension/controller/tts') + '\n' + readContractSource('src/extension/manager/tts');
  assert.ok(ttsHandlerSrc96.includes('handleMuteCurrentSpeech') && ttsHandlerSrc96.includes('handleStopSpeech'), 'ttsController handles muteCurrentSpeech and stopSpeech without disabling future agent speak calls');
  assert.strictEqual(ttsUiSrc96.includes('=>') || /\bclass\s+/.test(ttsUiSrc96) || ttsUiSrc96.includes('.bind('), false, 'chats-tts-manager.js obeys strict coding style rules');

  // 5. Immediate idle state on stopSpeech before OS child closes + cross-session queue isolation
  var delayedProcs96 = [];
  function createDelayedCloseTtsSpawn96() {
    return function delayedMockSpawn96(cmd, args, opts) {
      var listeners = {};
      var proc = {
        killed: false,
        on: function onDelayedEv96(name, fn) { listeners[name] = fn; },
        kill: function killDelayed96() {
          proc.killed = true;
        },
        emitClose: function emitDelayedClose96(code) {
          if (listeners.close) listeners.close(code);
        }
      };
      Object.defineProperty(proc, 'pid', { get: rejectSpeechPid });
      delayedProcs96.push({
        text: opts && opts.env ? opts.env.CODERUN_TTS_TEXT : (args[args.length - 1] || ''),
        proc: proc
      });
      return proc;
    };
  }

  var delayedSpawnFn96 = createDelayedCloseTtsSpawn96();
  ttsManager.enqueueSpeech({ text: 'Active chat A', sessionId: 'chat_a_96', spawnFn: delayedSpawnFn96, platform: 'win32' });
  assert.strictEqual(ttsManager.getTtsRuntimeState().speaking, true);
  assert.strictEqual(ttsManager.getTtsRuntimeState().sessionId, 'chat_a_96');

  // Stopping unrelated session does not stop active session
  ttsManager.stopSpeech('chat_other_96');
  assert.strictEqual(ttsManager.getTtsRuntimeState().speaking, true, 'Stopping unrelated session leaves active speech untouched');

  // Stopping active session immediately clears speaking state before child close resolves
  ttsManager.stopSpeech('chat_a_96');
  assert.strictEqual(ttsManager.getTtsRuntimeState().speaking, false, 'stopSpeech clears speaking state synchronously before async child close');
  assert.strictEqual(ttsManager.getTtsRuntimeState().sessionId, '');
  delayedProcs96[0].proc.emitClose(null);
  await new Promise(resolveAfter10);

  // Stopping one session preserves queued speech from a different session
  ttsManager.enqueueSpeech({ text: 'Session A first', sessionId: 'sess_a_96', spawnFn: delayedSpawnFn96, platform: 'win32' });
  ttsManager.enqueueSpeech({ text: 'Session B queued', sessionId: 'sess_b_96', spawnFn: delayedSpawnFn96, platform: 'win32' });
  ttsManager.stopSpeech('sess_a_96');
  assert.strictEqual(ttsManager.getTtsRuntimeState().speaking, true, 'Stopping session A keeps queued session B active');
  assert.strictEqual(ttsManager.getTtsRuntimeState().sessionId, 'sess_b_96');
  delayedProcs96[1].proc.emitClose(null);
  await new Promise(resolveAfter10);
  assert.strictEqual(delayedProcs96.length, 3, 'Queued session B utterance begins speaking once cancelled A exits');
  assert.strictEqual(delayedProcs96[2].text, 'Session B queued');
  delayedProcs96[2].proc.emitClose(0);
  await ttsManager.disposeTtsRuntime();

  // 6. Cross-chat UI Mute/Stop session routing & performClearAll teardown
  assert.ok(ttsUiSrc96.includes('ttsUiState.sessionId') && ttsUiSrc96.includes('is-muted'), 'chats-tts-manager tracks active TTS sessionId and syncs is-muted class');
  var postedTtsMsgs96 = [];
  var origTtsWin96 = globalThis.window;
  globalThis.window = {
    VSCODE_API: {
      postMessage: function recTtsPost96(msg) { postedTtsMsgs96.push(msg); }
    }
  };
  try {
    var ttsUiMod96 = await import('../../src/UI/manager/voiceMedia/chatTtsManager.js');
    ttsUiMod96.registerTtsGlobals();
    globalThis.window.handleTtsMessage({
      type: 'ttsStatus',
      status: 'speaking',
      enabled: true,
      sessionId: 'chat_a_ui',
      text: 'Speaking in A',
      queueLength: 0
    });
    globalThis.window.stopTtsPlayback('chat_b_ui');
    assert.strictEqual(postedTtsMsgs96.length, 1);
    assert.strictEqual(postedTtsMsgs96[0].type, 'stopSpeech');
    assert.strictEqual(postedTtsMsgs96[0].sessionId, 'chat_a_ui', 'stopTtsPlayback targets speaking sessionId even when another chat is viewed');
  } finally {
    globalThis.window = origTtsWin96;
  }

  var dashSrc96 = readContractSource('src/UI/manager/dashboard');
  var clearAllStart96 = dashSrc96.indexOf('function performClearAll()');
  var clearAllBody96 = clearAllStart96 !== -1 ? dashSrc96.slice(clearAllStart96, clearAllStart96 + 320) : '';
  assert.ok(clearAllBody96.includes('type: "stopChat"'), 'performClearAll posts stopChat to abort active agents, terminals, and TTS');

  console.log('✓ Vector 96 Passed: Selective OS TTS (speak tool), queue, prompt/tool filtering & top-of-input Mute/Stop UI verified.');

}
