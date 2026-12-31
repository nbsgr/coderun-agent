import * as intelligence from '../models/intelligencePage.js';
import * as hd from '../hooks/hookDashboard.js';
// shellLayout.js
// Builds the main VS Code sidebar/panel shell, initializes DOM listeners, and routes views.
// Pure functions, traditional function declarations only.

import * as bedrockRegions from '../settings/bedrockRegions.js';
import * as cq from '../subagents/childRequests.js';
import * as cs from './conversationStore.js';
import * as ds from './dashboardState.js';
import * as sb from './sidebarThreads.js';
import * as sr from './sidebarResizer.js';
import * as mf from '../mcp/mcpModalForm.js';
import * as mp from '../mcp/mcpPanelManager.js';
import * as ms from '../models/modelSelector.js';
import * as rp from '../rules/rulesPanelManager.js';
import * as ps from '../settings/providerSettings.js';
import * as sv from '../subagents/dashboardSubagentsView.js';
import * as sa from '../subagents/subagentSettingsView.js';
import * as tz from '../traces/subagentTracesView.js';
import * as tv from '../traces/tracesView.js';

// ==========================================
// DASHBOARD SHELL LAYOUT, NAVIGATION & PANEL ROUTER
// ==========================================

// Register cross-module hooks on ds.hooks during shell initialization


export function renderDashboard(container) {
  if (!container) return;
  ps.removeRetiredQwenCookie();
  cs.loadConversations();
  container.innerHTML = buildShell();
  initUI();
  sb.renderSidebar();

  var sidebar = document.getElementById("cr-chat-sidebar");
  var resizer = document.getElementById("cr-sidebar-resizer");
  if (sidebar) {
    sidebar.classList.toggle("open", ds.state.sidebarOpen);
    sidebar.classList.toggle("closed", !ds.state.sidebarOpen);
    sr.initSidebarResizer(sidebar, resizer);
  }

  var hasActive = false;
  if (ds.state.activeConversationId) {
    for (var i = 0; i < ds.state.conversations.length; i++) {
      if (ds.state.conversations[i].id === ds.state.activeConversationId) {
        hasActive = true;
        break;
      }
    }
  }
  if (ds.state.activeConversationId && hasActive) {
    sb.selectConversation(ds.state.activeConversationId);
  } else if (ds.state.conversations.length) {
    sb.selectConversation(ds.state.conversations[0].id);
  } else {
    sb.selectConversation(null);
  }

  if (ds.state.isVsCode && window.VSCODE_API) {
    ds.state.isLoadingModels = true;
    ms.renderModelOptions();
    ms.updateModelSelectValue();
    window.VSCODE_API.postMessage({
      type: "webviewReady",
      activeConversationId: ds.state.activeConversationId || null
    });
  } else {
    ps.loadStandaloneSettings();
    ms.loadModels();
  }
}

function buildShell() {
  return (
    '<div class="cr-root">' +
      '<div class="cr-body">' +
        '<nav class="cr-rail">' +
          '<button id="rail-toggle" class="cr-rail-btn" title="Toggle chats">☰</button>' +
          '<button id="rail-chat" class="cr-rail-btn active" title="Chat">💬</button>' +
          '<button id="rail-settings" class="cr-rail-btn" title="Settings">⚙</button>' +
          '<button id="rail-intelligence" class="cr-rail-btn" title="Model Intelligence" aria-label="Model Intelligence"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3M9 9h6v6H9z"/></svg></button>' +
          '<button id="rail-rules" class="cr-rail-btn" title="Rules">📋</button>' +
          '<button id="rail-mcp" class="cr-rail-btn" title="Model Context Protocol (MCP)">' +
            '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>' +
          '</button>' +
          '<button id="rail-hooks" class="cr-rail-btn" title="Project Hooks" aria-label="Project Hooks">⚡</button>' +
          '<button id="rail-subagents" class="cr-rail-btn" title="Subagent Settings">🤖</button>' +
          '<button id="rail-shortcuts" class="cr-rail-btn" title="Keyboard Shortcuts">' +
            '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2" ry="2"></rect><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"></path></svg>' +
          '</button>' +
        '</nav>' +
        '<main class="cr-viewport">' +
          '<section id="panel-chat" class="cr-panel active">' +
            '<div class="cr-chat-layout">' +
              '<aside id="cr-chat-sidebar" class="cr-sidebar open">' +
                '<div class="cr-sidebar-head"><span>Chats</span><button id="newChatBtn" class="cr-mini-btn" title="New chat">+</button></div>' +
                '<div id="thread-list" class="cr-thread-list"></div>' +
                '<div id="cr-sidebar-resizer" class="cr-sidebar-resizer" title="Drag to resize sidebar (double-click to reset)"></div>' +
              '</aside>' +
              '<section class="cr-chat-main">' +
                '<div class="cr-model-bar">' +
                  '<label for="modelInput">Model</label>' +
                  '<div class="cr-combobox">' +
                    '<label class="cr-model-field" for="modelInput">' +
                      '<input type="text" id="modelInput" aria-label="Model" aria-describedby="status-text" placeholder="Select model..." readonly autocomplete="off">' +
                      '<span class="cr-status" role="status" aria-live="polite">' +
                        '<span class="cr-status-dot connecting" id="status-dot" aria-hidden="true"></span>' +
                        '<span id="status-text">Connecting</span>' +
                      '</span>' +
                      '<span id="modelDropdownArrow" class="cr-combobox-arrow" aria-hidden="true">▼</span>' +
                    '</label>' +
                    '<div id="modelDropdownList" class="cr-combobox-list" style="display:none"></div>' +
                  '</div>' +
                  '<button id="refreshModelsBtn" class="cr-refresh-btn" title="Refresh models">↻</button>' +
                '</div>' +
                '<div class="cr-view-nav">' +
                  '<button id="viewNavChatsBtn" class="cr-view-nav-btn active"><span class="cr-view-nav-icon">💬</span><span class="cr-view-nav-label">A-Chats</span></button>' +
                  '<button id="viewNavTracesBtn" class="cr-view-nav-btn"><span class="cr-view-nav-icon">⚡</span><span class="cr-view-nav-label">A-Traces</span></button>' +
                  '<button id="viewNavSubagentsBtn" class="cr-view-nav-btn"><span class="cr-view-nav-icon">🤖</span><span class="cr-view-nav-label">Subagents</span></button>' +
                  '<button id="viewNavSubagentTracesBtn" class="cr-view-nav-btn"><span class="cr-view-nav-icon">🔀</span><span class="cr-view-nav-label">Sub-Traces</span></button>' +
                '</div>' +
                '<div id="chat-area-container"></div>' +
                '<div id="traces-area-container" style="display:none;"></div>' +
                '<div id="subagents-area-container" style="display:none; flex: 1; height: 100%; min-height: 0; width: 100%;"></div>' +
                '<div id="subagent-traces-area-container" style="display:none; flex: 1; height: 100%; min-height: 0; width: 100%;"></div>' +
              '</section>' +
            '</div>' +
          '</section>' +
          '<section id="panel-intelligence" class="cr-panel"><div class="cr-settings cr-intelligence"></div></section>' +
          '<section id="panel-settings" class="cr-panel">' +
            '<div class="cr-settings">' +
              '<div class="cr-input-group"><label>Provider</label><select id="cfgProvider"><option value="ollama">Ollama</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="gemini">Google Gemini</option><option value="openrouter">OpenRouter</option><option value="bedrock">AWS Bedrock</option><option value="xai">xAI (Grok)</option><option value="groq">Groq</option><option value="compatible">OpenAI Compatible</option></select></div>' +
              '<div class="cr-input-group" id="cfgCompatibleNameGroup" style="display:none"><label>Custom Provider Name</label><input type="text" id="cfgCompatibleName" placeholder="e.g. Bynara, LM Studio"></div>' +
              '<div class="cr-input-group" id="cfgCompatibleApiTypeGroup" style="display:none"><label>API Type</label><select id="cfgCompatibleApiType"><option value="openai">OpenAI Compatible (/v1/chat/completions)</option><option value="openai-responses">OpenAI Responses (/v1/responses)</option><option value="anthropic">Anthropic Compatible</option><option value="gemini">Gemini Native (streamGenerateContent)</option><option value="gemini-chat">Gemini Chat Completions</option></select></div>' +
              '<div class="cr-input-group" id="cfgBedrockGroup" style="display:none"><label for="cfgBedrockRegion">AWS Region</label><select id="cfgBedrockRegion">' + bedrockRegions.regionOptions() + '</select><input id="cfgBedrockCustom" style="display:none" aria-label="Custom AWS region or Bedrock URL" placeholder="Region or Bedrock Runtime / Mantle URL"><label for="cfgBedrockAuth">Authentication</label><select id="cfgBedrockAuth"><option value="openai">Bedrock API key</option><option value="aws-iam">AWS credentials (AWS_PROFILE or default chain)</option></select><small>Discover Runtime and Mantle where available. Choose mantle/ models for Mantle and global. profiles for Runtime. Only models with reported access appear by default. Expand other groups to inspect access checks. Check account access before use. Global profiles may process data outside your region.</small></div>' +
              '<div class="cr-input-group"><label>Base URL</label><input type="text" id="cfgBaseUrl" value="' + ds.esc(ds.state.baseUrl) + '" placeholder="e.g., https://api.example.com/v1"></div>' +
              '<div class="cr-input-group"><label>API Key</label><input type="password" id="cfgApiKey" value="" placeholder="sk-..."></div>' +
              '<div class="cr-input-group"><label>Model</label><input type="text" id="cfgModel" value="' + ds.esc(ds.state.settings.model) + '" placeholder="Model name (e.g., llama3, gpt-4)"></div>' +
              '<div class="cr-input-group" id="cfgReasoningEffortGroup"><label>Reasoning Effort</label><select id="cfgReasoningEffort"><option value="">Auto (Server Default)</option><option value="none">None (Off — for /chat/completions tool errors)</option><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="xhigh">Extra High</option><option value="max">Max</option></select></div>' +
              '<div class="cr-input-group"><label>Max Iterations</label><input type="number" id="cfgMaxIterations" value="20" min="1" max="100"></div>' +
              '<div class="cr-input-group"><label>Workspace Folder</label><div id="cfgWorkspaceDisplay" class="cr-workspace-display">' + ds.esc(ds.state.workspaceFolder || "(not detected)") + '</div></div>' +
              '<div class="cr-input-group cr-checkbox"><label><input type="checkbox" id="cfgStreaming" checked> Enable Streaming</label></div>' +
              '<div class="cr-input-group cr-checkbox"><label><input type="checkbox" id="cfgShowThinking" checked> Show Thinking</label></div>' +
              '<small>Choose tool permissions in the chat composer before sending a message.</small>' +
              '<div class="cr-input-group cr-checkbox"><label><input type="checkbox" id="cfgEnableTts" checked> Enable Voice Output (OS TTS speak tool)</label></div>' +
              '<div class="cr-input-group"><label>TTS Speech Rate (0.5 - 2.0)</label><input type="number" id="cfgTtsRate" value="1.0" min="0.5" max="2.0" step="0.1"></div>' +
              '<div class="cr-input-group"><label>TTS Voice Name (Optional)</label><input type="text" id="cfgTtsVoice" value="" placeholder="System default voice"></div>' +
              '<div class="cr-input-group cr-checkbox"><label><input type="checkbox" id="cfgEnableStt"> Enable Voice Input (On-Device STT)</label></div>' +
              '<div id="cfgSttDetails" class="cr-stt-config-card">' +
                '<label for="cfgDictationEngine">Speech recognition engine</label>' +
                '<select id="cfgDictationEngine"><option value="tinyasr">TinyASR (default)</option><option value="nemotron">Nemotron 3.5 ASR</option></select>' +
                '<div id="cfgSpeechNote" class="cr-stt-resource-note"></div>' +
                '<div class="cr-input-group cr-checkbox"><label><input type="checkbox" id="cfgPreloadStt"> Load TinyASR into RAM at startup</label></div>' +
                '<div class="cr-stt-status-row">' +
                  '<span id="cfgSttStatusText" class="cr-stt-status-text">Disabled (Not in RAM)</span>' +
                  '<button type="button" id="cfgPrepareSttBtn" class="cr-stt-action-btn">Download Speech Model...</button>' +
                '</div>' +
              '</div>' +
              '<button id="saveSettingsBtn" class="cr-save-btn">Save Settings</button>' +
              '<button id="clearAllConvBtn" class="cr-danger-btn">Clear All Conversations</button>' +
              '<div id="savedProvidersSection" class="cr-saved-providers"></div>' +
            '</div>' +
          '</section>' +
          '<section id="panel-rules" class="cr-panel">' +
            '<div class="cr-settings">' +
              '<div class="cr-rules-header-block">' +
                '<div class="cr-rules-header-row">' +
                  '<h3 class="cr-rules-heading">' +
                    '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;margin-right:6px;"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><polyline points="10 9 9 9 8 9"></polyline></svg>Rules' +
                  '</h3>' +
                  '<div class="cr-rules-order-tag">' +
                    'Rule order <span class="cr-order-global">Global</span> <span class="cr-order-arrow">→</span> <span class="cr-order-workspace">Workspace</span>' +
                  '</div>' +
                '</div>' +
                '<p class="cr-rules-desc">Instructions the agent follows automatically.</p>' +
                '<p class="cr-rules-subdesc">Global rules apply everywhere; workspace rules apply only to this project.</p>' +
              '</div>' +
              '<hr class="cr-rules-divider">' +
              '<div class="cr-rules-card">' +
                '<div class="cr-rules-card-header">' +
                  '<div class="cr-rules-card-title">' +
                    '<span class="cr-rules-icon">🌐</span>' +
                    '<span class="cr-rules-title-text global">GLOBAL</span>' +
                  '</div>' +
                  '<div class="cr-rules-path-container">' +
                    '<span class="cr-rules-path" id="rulesGlobalPath" title="~/.coderun/rules">~/.coderun/rules</span>' +
                    '<button class="cr-rules-open-file-btn" id="openGlobalRulesFileBtn" title="Open in VS Code editor">' +
                      '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:12px;height:12px;"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>' +
                    '</button>' +
                  '</div>' +
                '</div>' +
                '<p class="cr-rules-card-hint">Applied across all projects</p>' +
                '<div class="cr-rules-editor-wrapper">' +
                  '<div class="cr-rules-gutter" id="rulesGlobalGutter">' +
                    '<div class="cr-gutter-num">1</div>' +
                    '<div class="cr-gutter-num">2</div>' +
                    '<div class="cr-gutter-num">3</div>' +
                    '<div class="cr-gutter-num">4</div>' +
                    '<div class="cr-gutter-num">5</div>' +
                    '<div class="cr-gutter-num">6</div>' +
                  '</div>' +
                  '<textarea id="rulesGlobalTextarea" class="cr-rules-textarea" placeholder="Enter rules that apply to every project...&#10;Example: Always use ES modules, never require()."></textarea>' +
                '</div>' +
                '<div class="cr-rules-card-footer">' +
                  '<div class="cr-rules-status" id="rulesGlobalStatus">' +
                    '<span class="cr-rules-status-dot saved" id="rulesGlobalStatusDot"></span>' +
                    '<span class="cr-rules-status-text" id="rulesGlobalStatusText">Saved</span>' +
                    '<span class="cr-rules-status-time" id="rulesGlobalStatusTime"></span>' +
                  '</div>' +
                  '<div class="cr-rules-actions">' +
                    '<span class="cr-rules-kbd">Ctrl + S</span>' +
                    '<button id="saveGlobalRulesBtn" class="cr-rules-primary-save-btn">' +
                      '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;margin-right:4px;"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>Save' +
                    '</button>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<hr class="cr-rules-divider">' +
              '<div class="cr-rules-card">' +
                '<div class="cr-rules-card-header">' +
                  '<div class="cr-rules-card-title">' +
                    '<span class="cr-rules-icon">📂</span>' +
                    '<span class="cr-rules-title-text workspace">WORKSPACE</span>' +
                  '</div>' +
                  '<div class="cr-rules-path-container">' +
                    '<span class="cr-rules-path" id="rulesWorkspacePath" title=".coderunrules">.coderunrules</span>' +
                    '<button class="cr-rules-open-file-btn" id="openWorkspaceRulesFileBtn" title="Open in VS Code editor">' +
                      '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:12px;height:12px;"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>' +
                    '</button>' +
                  '</div>' +
                '</div>' +
                '<p class="cr-rules-card-hint">Applied only to this project</p>' +
                '<div class="cr-rules-editor-wrapper">' +
                  '<div class="cr-rules-gutter" id="rulesWorkspaceGutter">' +
                    '<div class="cr-gutter-num">1</div>' +
                    '<div class="cr-gutter-num">2</div>' +
                    '<div class="cr-gutter-num">3</div>' +
                    '<div class="cr-gutter-num">4</div>' +
                    '<div class="cr-gutter-num">5</div>' +
                    '<div class="cr-gutter-num">6</div>' +
                  '</div>' +
                  '<textarea id="rulesWorkspaceTextarea" class="cr-rules-textarea" placeholder="Enter rules for this project only...&#10;Example: Use PostgreSQL syntax for all queries."></textarea>' +
                '</div>' +
                '<div class="cr-rules-card-footer">' +
                  '<div class="cr-rules-status" id="rulesWorkspaceStatus">' +
                    '<span class="cr-rules-status-dot clean" id="rulesWorkspaceStatusDot"></span>' +
                    '<span class="cr-rules-status-text" id="rulesWorkspaceStatusText">No changes</span>' +
                    '<span class="cr-rules-status-time" id="rulesWorkspaceStatusTime"></span>' +
                  '</div>' +
                  '<div class="cr-rules-actions">' +
                    '<span class="cr-rules-kbd">Ctrl + S</span>' +
                    '<button id="saveWorkspaceRulesBtn" class="cr-rules-primary-save-btn">' +
                      '<svg class="cr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;margin-right:4px;"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>Save' +
                    '</button>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<hr class="cr-rules-divider">' +
              '<div class="cr-rules-precedence-card">' +
                '<h4 class="cr-precedence-heading">Rule precedence</h4>' +
                '<p class="cr-precedence-desc">The agent follows rules in this order:</p>' +
                '<div class="cr-precedence-flow">' +
                  '<div class="cr-precedence-box global">' +
                    '<div class="cr-precedence-box-title"><span class="cr-precedence-box-icon">🌐</span> GLOBAL</div>' +
                    '<div class="cr-precedence-box-sub">Applied everywhere</div>' +
                  '</div>' +
                  '<span class="cr-precedence-arrow">→</span>' +
                  '<div class="cr-precedence-box workspace">' +
                    '<div class="cr-precedence-box-title"><span class="cr-precedence-box-icon">📂</span> WORKSPACE</div>' +
                    '<div class="cr-precedence-box-sub">Applied to this project</div>' +
                  '</div>' +
                  '<span class="cr-precedence-arrow">→</span>' +
                  '<div class="cr-precedence-box agent">' +
                    '<div class="cr-precedence-box-title"><span class="cr-precedence-box-icon">🤖</span> AGENT</div>' +
                    '<div class="cr-precedence-box-sub">Final instructions</div>' +
                  '</div>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</section>' +
          '<section id="panel-mcp" class="cr-panel">' +
            '<div class="cr-settings cr-mcp-panel-content">' +
              '<div class="cr-mcp-top-header">' +
                '<div class="cr-mcp-header-top-row">' +
                  '<div class="cr-mcp-header-title-box">' +
                    '<div class="cr-mcp-icon-box">' +
                      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#58a6ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>' +
                    '</div>' +
                    '<h3 class="cr-mcp-header-title">Model Context Protocol (MCP)</h3>' +
                  '</div>' +
                  '<button id="addMcpServerBtn" class="cr-btn-add-mcp" type="button">' +
                    '<span style="font-size:14px;margin-right:2px;">+</span>' +
                    '<span>Add MCP</span>' +
                    '<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" style="margin-left:4px;"><path d="M7 10l5 5 5-5z"/></svg>' +
                  '</button>' +
                '</div>' +
                '<div class="cr-mcp-header-divider"></div>' +
                '<div class="cr-mcp-header-desc">' +
                  '<p class="cr-mcp-header-p">Connect built-in free tools or custom servers (Python, Node, SSE, HTTP).</p>' +
                  '<p class="cr-mcp-header-p-sub">Tools are auto-discovered, presented to the model, and guarded by your permission flow.</p>' +
                '</div>' +
              '</div>' +
              '<div class="cr-mcp-global-card">' +
                '<label class="cr-switch" title="Toggle Function Calling / Agent Tools">' +
                  '<input type="checkbox" id="mcpGlobalToolsToggle" checked class="cr-switch-input">' +
                  '<span class="cr-switch-slider"></span>' +
                '</label>' +
                '<div class="cr-mcp-global-card-text">' +
                  '<strong class="cr-mcp-global-card-title">Enable Function Calling / Agent Tools</strong>' +
                  '<div class="cr-mcp-global-card-sub">When disabled, tools parameter is omitted from API requests so models/APIs that block tools will not error.</div>' +
                '</div>' +
              '</div>' +
              '<div id="mcpServerList" class="cr-mcp-list">' +
                '<div class="cr-mcp-empty">Loading MCP servers...</div>' +
              '</div>' +
            '</div>' +
          '</section>' +
          '<section id="panel-hooks" class="cr-panel"><div class="cr-settings cr-hook-dashboard"></div></section>' +
          '<section id="panel-subagents" class="cr-panel">' +
            '<div class="cr-settings cr-subagent-settings-panel">' +
              '<div class="cr-subagent-top-header">' +
                '<div class="cr-subagent-header-row">' +
                  '<div class="cr-subagent-header-title-box">' +
                    '<div class="cr-subagent-icon-box">🤖</div>' +
                    '<div>' +
                      '<h3 class="cr-subagent-header-title">Subagent Settings</h3>' +
                      '<p class="cr-subagent-header-sub">Configure dedicated provider, model, and execution limits for subagent workers</p>' +
                    '</div>' +
                  '</div>' +
                '</div>' +
                '<div class="cr-subagent-header-divider"></div>' +
              '</div>' +
              '<div class="cr-subagent-active-card">' +
                '<div class="cr-subagent-card-title-row">' +
                  '<span class="cr-subagent-pulse-dot"></span>' +
                  '<span class="cr-subagent-card-heading">Active Subagent Runtime</span>' +
                '</div>' +
                '<div class="cr-subagent-active-details">' +
                  '<div class="cr-subagent-status-pill">' +
                    '<span class="cr-subagent-pill-label">Provider</span>' +
                    '<span id="subagentActiveProviderDisplay" class="cr-subagent-pill-value">(Inherited)</span>' +
                  '</div>' +
                  '<div class="cr-subagent-status-pill">' +
                    '<span class="cr-subagent-pill-label">Model</span>' +
                    '<span id="subagentActiveModelDisplay" class="cr-subagent-pill-value">(Inherited)</span>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<div class="cr-subagent-form">' +
                '<div class="cr-subagent-section-card">' +
                  '<div class="cr-subagent-section-header">' +
                    '<span class="cr-subagent-section-icon">⚡</span>' +
                    '<div>' +
                      '<h4 class="cr-subagent-section-title">Model &amp; Provider</h4>' +
                      '<p class="cr-subagent-section-desc">Select an isolated provider and model for subagents, or inherit from the main agent.</p>' +
                    '</div>' +
                  '</div>' +
                  '<div class="cr-input-group">' +
                    '<label for="subagentCfgProvider">Subagent Provider</label>' +
                    '<select id="subagentCfgProvider"><option value="">(Inherit from Main Agent)</option></select>' +
                    '<span class="cr-field-hint">Choose from saved providers or inherit main agent configuration.</span>' +
                  '</div>' +
                  '<div class="cr-input-group">' +
                    '<label for="subagentModelInput">Subagent Model</label>' +
                    '<div class="cr-combobox cr-subagent-combobox">' +
                      '<input type="text" id="subagentModelInput" placeholder="Select subagent model..." readonly autocomplete="off">' +
                      '<span id="subagentModelDropdownArrow" class="cr-combobox-arrow">▼</span>' +
                      '<div id="subagentModelDropdownList" class="cr-combobox-list" style="display:none"></div>' +
                    '</div>' +
                    '<span class="cr-field-hint">Specify model for subagents, or inherit from main chat.</span>' +
                  '</div>' +
                '</div>' +
                '<div class="cr-subagent-section-card">' +
                  '<div class="cr-subagent-section-header">' +
                    '<span class="cr-subagent-section-icon">⚙️</span>' +
                    '<div>' +
                      '<h4 class="cr-subagent-section-title">Execution &amp; Concurrency Limits</h4>' +
                      '<p class="cr-subagent-section-desc">Govern concurrency thresholds and iteration loops for subagent tasks.</p>' +
                    '</div>' +
                  '</div>' +
                  '<div class="cr-input-group">' +
                    '<label for="subagentCfgMaxConcurrent">Max Concurrent Subagents</label>' +
                    '<input type="number" id="subagentCfgMaxConcurrent" value="10" min="1" max="50">' +
                    '<span class="cr-field-hint">Simultaneous subagent executions allowed (1 – 50, default: 10).</span>' +
                  '</div>' +
                  '<div class="cr-input-group">' +
                    '<label for="subagentCfgMaxIterations">Subagent Max Iterations</label>' +
                    '<input type="number" id="subagentCfgMaxIterations" value="20" min="1" max="100">' +
                    '<span class="cr-field-hint">Maximum reasoning/tool loops per subagent run (1 – 100, default: 20).</span>' +
                  '</div>' +
                  '<div class="cr-input-group">' +
                    '<label for="subagentCfgMaxDepth">Subagent Max Depth</label>' +
                    '<input type="number" id="subagentCfgMaxDepth" value="1" min="0" max="3">' +
                    '<span class="cr-field-hint">Delegation nesting depth: 0 = disabled, 1 = parent only, 2+ = nested.</span>' +
                  '</div>' +
                '</div>' +
                '<div class="cr-subagent-actions">' +
                  '<button id="saveSubagentSettingsBtn" class="cr-save-btn cr-subagent-save-btn">Save Subagent Settings</button>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</section>' +
          '<section id="panel-shortcuts" class="cr-panel"></section>' +
        '</main>' +
      '</div>' +
      '<div id="mcpModalOverlay" class="cr-mcp-modal-overlay" style="display:none;">' +
        '<div class="cr-mcp-modal">' +
          '<div class="cr-mcp-modal-header">' +
            '<div class="cr-mcp-modal-title-wrap">' +
              '<div class="cr-mcp-modal-icon-box">' +
                '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#58a6ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
                  '<rect x="2" y="2" width="20" height="8" rx="2" ry="2"></rect>' +
                  '<rect x="2" y="14" width="20" height="8" rx="2" ry="2"></rect>' +
                  '<line x1="6" y1="6" x2="6.01" y2="6"></line>' +
                  '<line x1="6" y1="18" x2="6.01" y2="18"></line>' +
                '</svg>' +
              '</div>' +
              '<div>' +
                '<h3 class="cr-mcp-modal-title">Add MCP Server</h3>' +
                '<p class="cr-mcp-modal-subtitle">Connect an MCP server to extend your agent with external tools.</p>' +
              '</div>' +
            '</div>' +
            '<button id="closeMcpModalBtn" class="cr-mcp-modal-close-btn" title="Close">✕</button>' +
          '</div>' +
          '<div class="cr-mcp-modal-body">' +
            '<div class="cr-mcp-modal-section">' +
              '<div class="cr-mcp-sec-header-row">' +
                '<div class="cr-mcp-sec-title-group">' +
                  '<div class="cr-mcp-sec-title-left">' +
                    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#8b949e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>' +
                    '<span class="cr-mcp-sec-heading">Quick Setup (Popular Servers)</span>' +
                  '</div>' +
                  '<div class="cr-mcp-sec-sub">Select a template to pre-fill the configuration.</div>' +
                '</div>' +
                '<button type="button" id="mcpViewAllTemplatesBtn" class="cr-mcp-btn-secondary-link">' +
                  '<span>View All Templates</span>' +
                  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>' +
                '</button>' +
              '</div>' +
              '<div class="cr-mcp-templates-grid">' +
                '<div class="cr-mcp-template-card active" data-template="github">' +
                  '<div class="cr-mcp-template-icon">' +
                    '<svg width="26" height="26" viewBox="0 0 24 24" fill="#f0f6fc"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"/></svg>' +
                  '</div>' +
                  '<span class="cr-mcp-template-name">GitHub</span>' +
                '</div>' +
                '<div class="cr-mcp-template-card" data-template="web-fetch">' +
                  '<div class="cr-mcp-template-icon">' +
                    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#388bfd" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>' +
                  '</div>' +
                  '<span class="cr-mcp-template-name">Web Fetch</span>' +
                '</div>' +
                '<div class="cr-mcp-template-card" data-template="memory">' +
                  '<div class="cr-mcp-template-icon">' +
                    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#f778ba" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 4.44-2.04z"></path><path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-4.44-2.04z"></path></svg>' +
                  '</div>' +
                  '<span class="cr-mcp-template-name">Memory</span>' +
                '</div>' +
                '<div class="cr-mcp-template-card" data-template="postgres">' +
                  '<div class="cr-mcp-template-icon">' +
                    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#58a6ff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 11V4a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v7"></path><path d="M5 11a7 7 0 0 0 14 0"></path><path d="M9 22v-4"></path><path d="M15 22v-4"></path><path d="M9 18h6"></path></svg>' +
                  '</div>' +
                  '<span class="cr-mcp-template-name">PostgreSQL</span>' +
                '</div>' +
                '<div class="cr-mcp-template-card" data-template="mysql">' +
                  '<div class="cr-mcp-template-icon">' +
                    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#e3b341" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path></svg>' +
                  '</div>' +
                  '<span class="cr-mcp-template-name">MySQL</span>' +
                '</div>' +
                '<div class="cr-mcp-template-card" data-template="custom">' +
                  '<div class="cr-mcp-template-icon">' +
                    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#8b949e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0 2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>' +
                  '</div>' +
                  '<span class="cr-mcp-template-name">Custom</span>' +
                '</div>' +
              '</div>' +
            '</div>' +
            '<div class="cr-mcp-modal-section cr-mcp-server-config-section">' +
              '<div class="cr-mcp-sec-title-left" style="margin-bottom:12px;">' +
                '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#8b949e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0 2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>' +
                '<span class="cr-mcp-sec-heading">Server Configuration</span>' +
              '</div>' +
              '<div class="cr-mcp-form-group">' +
                '<label class="cr-mcp-form-label">Server Name <span class="cr-mcp-required">*</span></label>' +
                '<input type="text" id="mcpServerName" class="cr-mcp-form-input" value="github" placeholder="github">' +
                '<div class="cr-mcp-form-subtext">A friendly name to identify this server.</div>' +
              '</div>' +
              '<div class="cr-mcp-form-group">' +
                '<label class="cr-mcp-form-label">Transport Type <span class="cr-mcp-required">*</span> <span class="cr-mcp-info-badge" title="How the client connects to this MCP server">ⓘ</span></label>' +
                '<input type="radio" name="mcpTransportType" value="stdio" id="mcpRadioStdio" style="display:none;" checked>' +
                '<input type="radio" name="mcpTransportType" value="sse" id="mcpRadioSse" style="display:none;">' +
                '<div class="cr-mcp-transport-cards-row">' +
                  '<div id="mcpTransportCardStdio" class="cr-mcp-transport-card active" data-type="stdio">' +
                    '<div class="cr-mcp-transport-radio-circle"><div class="cr-mcp-transport-radio-dot"></div></div>' +
                    '<div class="cr-mcp-transport-text-wrap">' +
                      '<div class="cr-mcp-transport-title">Local Command</div>' +
                      '<div class="cr-mcp-transport-sub">Run a local command (Python, Node, Binary)</div>' +
                    '</div>' +
                  '</div>' +
                  '<div id="mcpTransportCardSse" class="cr-mcp-transport-card" data-type="sse">' +
                    '<div class="cr-mcp-transport-radio-circle"><div class="cr-mcp-transport-radio-dot"></div></div>' +
                    '<div class="cr-mcp-transport-text-wrap">' +
                      '<div class="cr-mcp-transport-title">Remote Server</div>' +
                      '<div class="cr-mcp-transport-sub">Connect via SSE or HTTP URL</div>' +
                    '</div>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<div id="mcpStdioFields">' +
                '<div class="cr-mcp-form-group">' +
                  '<label class="cr-mcp-form-label">Runtime Environment <span class="cr-mcp-required">*</span></label>' +
                  '<div class="cr-mcp-runtime-row">' +
                    '<button type="button" id="mcpRuntimeNodeBtn" class="cr-mcp-runtime-pill active" data-runtime="node">' +
                      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"></path><path d="M2 17l10 5 10-5"></path><path d="M2 12l10 5 10-5"></path></svg>' +
                      'Node.js (npx / node)' +
                    '</button>' +
                    '<button type="button" id="mcpRuntimePythonBtn" class="cr-mcp-runtime-pill" data-runtime="python">' +
                      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M11.914 2C9.28 2 7.64 3.16 7.64 5.37v2.49h4.36v.62H5.56C3.35 8.48 2 10.12 2 12.75c0 2.64 1.54 4.14 4.04 4.14h1.56v-2.18c0-2.49 1.7-4.36 4.36-4.36h4.35V7.86c0-2.21-1.78-5.86-4.4-5.86zm-1.25 1.56a.93.93 0 1 1 0 1.87.93.93 0 0 1 0-1.87z" fill="#387eb8"/><path d="M12.086 22c2.634 0 4.274-1.16 4.274-3.37v-2.49H12v-.62h6.44c2.21 0 3.56-1.64 3.56-4.27 0-2.64-1.54-4.14-4.04-4.14h-1.56v2.18c0 2.49-1.7 4.36-4.36 4.36H7.74v2.49c0 2.21 1.78 5.86 4.346 5.86zm1.25-1.56a.93.93 0 1 1 0-1.87.93.93 0 0 1 0 1.87z" fill="#ffe052"/></svg>' +
                      'Python (uvx / python)' +
                    '</button>' +
                  '</div>' +
                  '<div class="cr-mcp-form-subtext">Select runtime environment for executing this local MCP server.</div>' +
                '</div>' +
                '<div class="cr-mcp-form-group">' +
                  '<label class="cr-mcp-form-label">Command <span class="cr-mcp-required">*</span></label>' +
                  '<input type="text" id="mcpCommand" class="cr-mcp-form-input" value="npx" placeholder="npx">' +
                  '<div class="cr-mcp-form-subtext">The command to start the MCP server.</div>' +
                '</div>' +
                '<div class="cr-mcp-form-group">' +
                  '<label class="cr-mcp-form-label">Arguments / Script Path</label>' +
                  '<input type="text" id="mcpArgs" class="cr-mcp-form-input" value="-y @modelcontextprotocol/server-github" placeholder="-y @modelcontextprotocol/server-github">' +
                  '<div class="cr-mcp-form-subtext">Arguments for the command or path to your script.</div>' +
                '</div>' +
              '</div>' +
              '<div id="mcpSseFields" style="display:none;">' +
                '<div class="cr-mcp-form-group">' +
                  '<label class="cr-mcp-form-label">Server URL <span class="cr-mcp-required">*</span></label>' +
                  '<input type="text" id="mcpUrl" class="cr-mcp-form-input" placeholder="http://localhost:8000/sse or https://mcp.domain.com/sse">' +
                  '<div class="cr-mcp-form-subtext">The SSE or HTTP endpoint for the MCP server.</div>' +
                '</div>' +
                '<div class="cr-mcp-form-group">' +
                  '<label class="cr-mcp-form-label">Headers / Auth (Optional)</label>' +
                  '<input type="text" id="mcpHeaders" class="cr-mcp-form-input" placeholder="Authorization: Bearer mytoken">' +
                  '<div class="cr-mcp-form-subtext">Comma-separated headers (e.g. Authorization: Bearer token).</div>' +
                '</div>' +
              '</div>' +
              '<div class="cr-mcp-form-group">' +
                '<div class="cr-mcp-env-header-row">' +
                  '<label class="cr-mcp-form-label" style="margin-bottom:0;">Environment Variables (Optional) <span class="cr-mcp-info-badge" title="Custom environment variables injected into the process">ⓘ</span></label>' +
                  '<button type="button" id="mcpAddEnvVarBtn" class="cr-mcp-btn-add-var">+ Add Variable</button>' +
                '</div>' +
                '<div class="cr-mcp-env-table">' +
                  '<div class="cr-mcp-env-table-header">' +
                    '<span class="cr-mcp-env-th-key">Key</span>' +
                    '<span class="cr-mcp-env-th-val">Value</span>' +
                    '<span class="cr-mcp-env-th-act"></span>' +
                  '</div>' +
                  '<div id="mcpEnvRowsContainer" class="cr-mcp-env-rows-container">' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<details class="cr-mcp-advanced-details" id="mcpAdvancedDetails">' +
                '<summary class="cr-mcp-advanced-summary">' +
                  '<div class="cr-mcp-adv-summary-left">' +
                    '<svg class="cr-mcp-adv-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"></polyline></svg>' +
                    '<span>Advanced Options</span>' +
                  '</div>' +
                  '<span id="mcpAdvToggleText" class="cr-mcp-adv-toggle-link">Show</span>' +
                '</summary>' +
                '<div class="cr-mcp-advanced-body">' +
                  '<div class="cr-mcp-form-group">' +
                    '<label class="cr-mcp-form-label">Custom Working Directory (Optional)</label>' +
                    '<input type="text" id="mcpCwd" class="cr-mcp-form-input" placeholder="e.g. C:/projects/my-mcp-server">' +
                  '</div>' +
                  '<div class="cr-mcp-form-group">' +
                    '<label class="cr-mcp-form-label">Initialization Timeout (Seconds)</label>' +
                    '<input type="number" id="mcpTimeout" class="cr-mcp-form-input" value="15" min="5" max="120">' +
                  '</div>' +
                '</div>' +
              '</details>' +
              '<div class="cr-mcp-perm-check-wrap">' +
                '<div class="cr-mcp-perm-label-texts">' +
                  '<strong class="cr-mcp-perm-title">Tool approval required</strong>' +
                  '<span class="cr-mcp-perm-sub">You can remember approval for the same tool and arguments in this chat.</span>' +
                '</div>' +
              '</div>' +
              '<div id="mcpModalError" class="cr-mcp-error-box" style="display:none;"></div>' +
            '</div>' +
          '</div>' +
          '<div class="cr-mcp-modal-footer">' +
            '<button id="cancelMcpModalBtn" type="button" class="cr-btn-modal-cancel">Cancel</button>' +
            '<button id="saveMcpModalBtn" type="button" class="cr-btn-modal-primary">Connect & Save</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>'
  );
}

function initUI() {
  document.getElementById("rail-toggle").onclick = sb.toggleSidebar;
  var chatMainEl = document.querySelector(".cr-chat-main");
  if (chatMainEl) {
    chatMainEl.addEventListener("click", sb.handleChatMainOverlayDismiss, true);
  }
  document.getElementById("rail-chat").onclick = handleRailChatClick;
  document.getElementById("rail-settings").onclick = handleRailSettingsClick;
  var intelligenceButton = document.getElementById('rail-intelligence');
  if (intelligenceButton) intelligenceButton.onclick = openIntelligence;
  var railRulesBtn = document.getElementById("rail-rules");
  if (railRulesBtn) railRulesBtn.onclick = handleRailRulesClick;
  var saveGlobalBtn = document.getElementById("saveGlobalRulesBtn");
  if (saveGlobalBtn) saveGlobalBtn.onclick = rp.handleSaveGlobalRules;
  var saveWorkspaceBtn = document.getElementById("saveWorkspaceRulesBtn");
  if (saveWorkspaceBtn) saveWorkspaceBtn.onclick = rp.handleSaveWorkspaceRules;

  var globalTa = document.getElementById("rulesGlobalTextarea");
  if (globalTa) {
    globalTa.oninput = rp.handleRulesGlobalTextareaInput;
    globalTa.onscroll = rp.handleRulesGlobalScroll;
    globalTa.onkeydown = rp.handleRulesGlobalKeyDown;
  }
  var wsTa = document.getElementById("rulesWorkspaceTextarea");
  if (wsTa) {
    wsTa.oninput = rp.handleRulesWorkspaceTextareaInput;
    wsTa.onscroll = rp.handleRulesWorkspaceScroll;
    wsTa.onkeydown = rp.handleRulesWorkspaceKeyDown;
  }
  var openGlobalBtn = document.getElementById("openGlobalRulesFileBtn");
  if (openGlobalBtn) openGlobalBtn.onclick = rp.handleOpenGlobalRulesFile;
  var openWsBtn = document.getElementById("openWorkspaceRulesFileBtn");
  if (openWsBtn) openWsBtn.onclick = rp.handleOpenWorkspaceRulesFile;
  document.getElementById("newChatBtn").onclick = sb.createNewChat;
  var refreshBtn = document.getElementById("refreshModelsBtn");
  if (refreshBtn) refreshBtn.onclick = ms.handleRefreshModelsBtnClick;

  var modelInput = document.getElementById("modelInput");
  if (modelInput) {
    modelInput.onclick = ms.handleModelInputClick;
    modelInput.onkeydown = function openModelPicker(event) {
      if (!['Enter', ' ', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      ms.handleModelInputClick(event);
    };
    modelInput.oninput = ms.handleModelInputInput;
  }

  document.addEventListener("click", ms.handleDocumentClickCloseDropdown);

  var cfgProviderEl = document.getElementById("cfgProvider");
  if (cfgProviderEl) {
    cfgProviderEl.onchange = ps.handleCfgProviderChange;
    cfgProviderEl.onfocus = ps.handleCfgProviderFocus;
  }

  var cfgCompApiTypeEl = document.getElementById("cfgCompatibleApiType");
  if (cfgCompApiTypeEl) {
    cfgCompApiTypeEl.onchange = ps.handleCompApiTypeChange;
  }

  document.getElementById("saveSettingsBtn").onclick = ps.handleSaveSettingsClick;

  var engineEl = document.getElementById("cfgDictationEngine");
  if (engineEl) engineEl.onchange = ps.handleCfgEnableSttChange;
  var cfgEnableSttEl = document.getElementById("cfgEnableStt");
  if (cfgEnableSttEl) {
    cfgEnableSttEl.onchange = ps.handleCfgEnableSttChange;
  }
  var cfgPrepareSttBtn = document.getElementById("cfgPrepareSttBtn");
  if (cfgPrepareSttBtn) {
    cfgPrepareSttBtn.onclick = ps.handlePrepareSttClick;
  }

  document.getElementById("clearAllConvBtn").onclick = ps.handleClearAllConvClick;


  var chatsBtn = document.getElementById("viewNavChatsBtn");
  if (chatsBtn) chatsBtn.onclick = handleViewNavChatsClick;

  var tracesBtn = document.getElementById("viewNavTracesBtn");
  if (tracesBtn) tracesBtn.onclick = handleViewNavTracesClick;

  var subagentsBtn = document.getElementById("viewNavSubagentsBtn");
  if (subagentsBtn) subagentsBtn.onclick = handleViewNavSubagentsClick;

  var subagentTracesBtn = document.getElementById("viewNavSubagentTracesBtn");
  if (subagentTracesBtn) subagentTracesBtn.onclick = handleViewNavSubagentTracesClick;

  var railMcpBtn = document.getElementById("rail-mcp");
  if (railMcpBtn) railMcpBtn.onclick = handleRailMcpClick;

  var hookButton = document.getElementById('rail-hooks');
  function openHooks() {
    switchPanel('panel-hooks', hookButton);
    hd.request('refresh');
  }
  if (hookButton) hookButton.onclick = openHooks;
  var railSubagentsBtn = document.getElementById("rail-subagents");
  if (railSubagentsBtn) railSubagentsBtn.onclick = handleRailSubagentsClick;

  var railShortcutsBtn = document.getElementById("rail-shortcuts");
  if (railShortcutsBtn) railShortcutsBtn.onclick = handleRailShortcutsClick;

  var saveSubagentBtn = document.getElementById("saveSubagentSettingsBtn");
  if (saveSubagentBtn) saveSubagentBtn.onclick = sa.handleSaveSubagentSettingsClick;

  var subagentProviderSelect = document.getElementById("subagentCfgProvider");
  if (subagentProviderSelect) subagentProviderSelect.onchange = sa.handleSubagentProviderChange;

  var subagentModelInput = document.getElementById("subagentModelInput");
  if (subagentModelInput) subagentModelInput.onclick = sa.handleSubagentModelInputClick;

  var subagentModelArrow = document.getElementById("subagentModelDropdownArrow");
  if (subagentModelArrow) subagentModelArrow.onclick = sa.handleSubagentModelInputClick;

  var addMcpBtn = document.getElementById("addMcpServerBtn");
  if (addMcpBtn) addMcpBtn.onclick = mf.openAddMcpModal;

  var closeMcpBtn = document.getElementById("closeMcpModalBtn");
  if (closeMcpBtn) closeMcpBtn.onclick = mf.closeAddMcpModal;

  var cancelMcpBtn = document.getElementById("cancelMcpModalBtn");
  if (cancelMcpBtn) cancelMcpBtn.onclick = mf.closeAddMcpModal;

  var saveMcpBtn = document.getElementById("saveMcpModalBtn");
  if (saveMcpBtn) saveMcpBtn.onclick = mf.handleSaveMcpServer;

  var tCardStdio = document.getElementById("mcpTransportCardStdio");
  var tCardSse = document.getElementById("mcpTransportCardSse");
  if (tCardStdio) tCardStdio.onclick = mf.handleTransportCardStdioClick;
  if (tCardSse) tCardSse.onclick = mf.handleTransportCardSseClick;

  var runtimeNodeBtn = document.getElementById("mcpRuntimeNodeBtn");
  var runtimePythonBtn = document.getElementById("mcpRuntimePythonBtn");
  if (runtimeNodeBtn) runtimeNodeBtn.onclick = mf.handleRuntimeNodeClick;
  if (runtimePythonBtn) runtimePythonBtn.onclick = mf.handleRuntimePythonClick;

  var globalToolsToggle = document.getElementById("mcpGlobalToolsToggle");
  if (globalToolsToggle) {
    globalToolsToggle.onchange = mp.handleGlobalToolsToggleChange;
  }

  var templateCards = document.querySelectorAll(".cr-mcp-template-card");
  for (var tc = 0; tc < templateCards.length; tc++) {
    templateCards[tc].onclick = mf.handleTemplateCardClick;
  }

  var addVarBtn = document.getElementById("mcpAddEnvVarBtn");
  if (addVarBtn) addVarBtn.onclick = mf.handleAddEnvVarClick;

  var envRowsContainer = document.getElementById("mcpEnvRowsContainer");
  if (envRowsContainer) envRowsContainer.onclick = mf.handleEnvRowsContainerClick;

  var advDetails = document.getElementById("mcpAdvancedDetails");
  if (advDetails) advDetails.ontoggle = mf.handleAdvancedDetailsToggle;

  var viewAllBtn = document.getElementById("mcpViewAllTemplatesBtn");
  if (viewAllBtn) viewAllBtn.onclick = mf.handleViewAllTemplatesClick;

  var modalOverlay = document.getElementById("mcpModalOverlay");
  if (modalOverlay) modalOverlay.onclick = mf.handleModalOverlayClick;

  document.addEventListener("keydown", handleDocumentKeyDown);

  ps.updateSettingsUI();
}

function handleViewNavChatsClick() {
  switchSubView("chats");
}

function handleViewNavTracesClick() {
  switchSubView("traces");
}

function handleViewNavSubagentsClick() {
  switchSubView("subagents");
}

function handleViewNavSubagentTracesClick() {
  switchSubView("subagentTraces");
}

export function switchSubView(viewName, targetSubagentId) {
  var chatsBtn = document.getElementById("viewNavChatsBtn");
  var tracesBtn = document.getElementById("viewNavTracesBtn");
  var subagentsBtn = document.getElementById("viewNavSubagentsBtn");
  var subagentTracesBtn = document.getElementById("viewNavSubagentTracesBtn");
  var chatArea = document.getElementById("chat-area-container");
  var tracesArea = document.getElementById("traces-area-container");
  var subagentsArea = document.getElementById("subagents-area-container");
  var subagentTracesArea = document.getElementById("subagent-traces-area-container");

  if (chatsBtn) chatsBtn.classList.remove("active");
  if (tracesBtn) tracesBtn.classList.remove("active");
  if (subagentsBtn) subagentsBtn.classList.remove("active");
  if (subagentTracesBtn) subagentTracesBtn.classList.remove("active");

  if (chatArea) chatArea.style.display = "none";
  if (tracesArea) tracesArea.style.display = "none";
  if (subagentsArea) subagentsArea.style.display = "none";
  if (subagentTracesArea) subagentTracesArea.style.display = "none";

  if (viewName === "traces") {
    if (tracesBtn) tracesBtn.classList.add("active");
    if (tracesArea) {
      tracesArea.style.display = "flex";
      tv.renderTracesView(tracesArea);
      if (ds.state.activeConversationId && ds.state.isVsCode && window.VSCODE_API) {
        window.VSCODE_API.postMessage({ type: "getTraces", sessionId: ds.state.activeConversationId });
      }
    }
  } else if (viewName === "subagents") {
    if (subagentsBtn) subagentsBtn.classList.add("active");
    if (subagentsArea) {
      subagentsArea.style.display = "flex";
      subagentsArea.style.flex = "1";
      subagentsArea.style.height = "100%";
      subagentsArea.style.minHeight = "0";
      cq.requestChildren(ds.state.activeConversationId, 'getSubagents');
      sv.renderSubagentsView(subagentsArea, targetSubagentId);
    }
  } else if (viewName === "subagentTraces") {
    if (subagentTracesBtn) subagentTracesBtn.classList.add("active");
    if (subagentTracesArea) {
      subagentTracesArea.style.display = "flex";
      subagentTracesArea.style.flex = "1";
      subagentTracesArea.style.height = "100%";
      subagentTracesArea.style.minHeight = "0";
      cq.requestChildren(ds.state.activeConversationId, 'getSubagentTraces');
      tz.renderSubagentTracesView(subagentTracesArea, targetSubagentId);
    }
  } else {
    if (chatsBtn) chatsBtn.classList.add("active");
    if (chatArea) chatArea.style.display = "flex";
  }
}

function handleRailChatClick() {
  switchPanel("panel-chat", this);
}

function openIntelligence() {
  switchPanel('panel-intelligence', this);
  intelligence.open(document.querySelector('.cr-intelligence'));
}

function handleRailSettingsClick() {
  switchPanel("panel-settings", this);
  ps.updateSettingsUI();
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "getSettings" });
  }
}

function handleRailRulesClick() {
  switchPanel("panel-rules", this);
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "loadRules" });
  }
}

function handleRailMcpClick() {
  switchPanel("panel-mcp", this);
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "loadMcpServers" });
  }
}

function handleRailSubagentsClick() {
  switchPanel("panel-subagents", this);
  sa.renderSubagentSettings();
}

function handleRailShortcutsClick() {
  switchPanel("panel-shortcuts", this);
  var shortcutsPanel = document.getElementById("panel-shortcuts");
  if (shortcutsPanel && window.CODERUN_SHORTCUTS && typeof window.CODERUN_SHORTCUTS.mountShortcutsPanel === "function") {
    window.CODERUN_SHORTCUTS.mountShortcutsPanel(shortcutsPanel);
  }
  if (ds.state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "loadKeybindings" });
  }
}

function handleDocumentKeyDown(event) {
  if (window.CODERUN_SHORTCUTS && typeof window.CODERUN_SHORTCUTS.handleGlobalKeyDown === "function") {
    return;
  }
  var isNewChatKey = event.key && event.key.toLowerCase() === "n" && (
    ((event.ctrlKey || event.metaKey) && event.altKey) ||
    (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey)
  );
  if (isNewChatKey) {
    event.preventDefault();
    sb.createNewChat();
  }
}

export function switchPanel(panelId, button) {
  if (panelId !== 'panel-intelligence') intelligence.close();
  if (panelId !== "panel-shortcuts" && window.CODERUN_SHORTCUTS && window.CODERUN_SHORTCUTS.panel && typeof window.CODERUN_SHORTCUTS.panel.stopRecording === "function") {
    window.CODERUN_SHORTCUTS.panel.stopRecording();
  }
  var panels = document.querySelectorAll(".cr-panel");
  for (var i = 0; i < panels.length; i++) {
    panels[i].classList.remove("active");
  }
  var railBtns = document.querySelectorAll(".cr-rail-btn");
  for (var j = 0; j < railBtns.length; j++) {
    railBtns[j].classList.remove("active");
  }
  document.getElementById(panelId).classList.add("active");
  if (button) button.classList.add("active");
}

export function updateAgentTimelineStub() {}

export function clearAgentTimelineStub() {}

export function appendTerminalLineStub() {}

export function forwardTerminalEventStub() {}

export function registerDashboardHooks() {
  ds.hooks.selectConversation = sb.selectConversation;
  ds.hooks.renderSidebar = sb.renderSidebar;
  ds.hooks.updateSettingsUI = ps.updateSettingsUI;
  ds.hooks.renderSavedProviders = ps.renderSavedProviders;
  ds.hooks.renderModelOptions = ms.renderModelOptions;
  ds.hooks.updateModelStatus = ms.updateModelStatus;
  ds.hooks.checkHealth = ms.checkHealth;
  ds.hooks.loadModels = ms.loadModels;
  ds.hooks.switchSubView = switchSubView;
  ds.hooks.switchPanel = switchPanel;
  ds.hooks.renderTracesView = tv.renderTracesView;
  ds.hooks.renderSubagentsView = sv.renderSubagentsView;
  ds.hooks.renderSubagentTracesView = tz.renderSubagentTracesView;
  ds.hooks.renderMcpPanel = mp.renderMcpPanel;
  ds.hooks.renderSubagentSettings = sa.renderSubagentSettings;
  ds.hooks.updateModelSelectValue = ms.updateModelSelectValue;
  ds.hooks.performClearAll = sb.performClearAll;
}
