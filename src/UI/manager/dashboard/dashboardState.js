// dashboardState.js
// Holds shared dashboard state, provider defaults, storage keys, hooks, and read getters.
// Pure functions, traditional function declarations only.

// ==========================================
// DASHBOARD SHARED STATE, CONSTANTS & HOOKS
// ==========================================

export var DEFAULT_BASE_URL = "http://localhost:11434/v1";
export var PROVIDER_DEFAULT_URLS = {
  ollama: "http://localhost:11434/v1",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  openrouter: "https://openrouter.ai/api/v1",
  bedrock: "https://bedrock-runtime.ap-southeast-2.amazonaws.com",
  xai: "https://api.x.ai/v1",
  groq: "https://api.groq.com/openai/v1",
  compatible: ""
};
export var API_TYPE_LABELS = {
  openai: 'Compatible',
  'openai-responses': 'Responses',
  anthropic: 'Anthropic',
  'gemini-chat': 'Gemini Chat Completions',
  gemini: 'Gemini Native'
};

// Format display label for saved provider dropdowns using Open/Closed lookup
export function formatProviderDisplayLabel(providerName, savedCfg) {
  var nameStr = String(providerName || '');
  if (!nameStr) return '';
  if (nameStr === 'bedrock') return 'AWS Bedrock';
  if (nameStr.startsWith('compatible:')) {
    var shortName = nameStr.substring(11);
    var apiType = (savedCfg && savedCfg.apiType) || 'openai';
    var typeLabel = API_TYPE_LABELS[apiType] || 'Compatible';
    return shortName + ' (' + typeLabel + ')';
  }
  return nameStr.charAt(0).toUpperCase() + nameStr.slice(1);
}

export var STORAGE_KEY = "coderun_conversations";
export var SETTINGS_KEY = "coderun_settings";
export var MODEL_KEY = "coderun_selected_model";

export var vscodeState = {};
if (typeof window !== "undefined" && !!window.VSCODE && window.VSCODE_API) {
  try {
    vscodeState = window.VSCODE_API.getState() || {};
  } catch (e) {
    console.debug("[DASHBOARD STATE] State read notice:", e ? e.message : e);
  }
}

export var state = {
  sidebarOpen: vscodeState.sidebarOpen !== undefined ? vscodeState.sidebarOpen : true,
  sidebarWidth: Math.max(230, Number(vscodeState.sidebarWidth || (typeof localStorage !== "undefined" ? localStorage.getItem("coderun_sidebar_width") : 0)) || 230),
  conversations: vscodeState.conversations || [],
  activeConversationId: vscodeState.activeConversationId || null,
  renamingId: null,
  renameValue: "",
  selectedModel: "",
  selectedProvider: "",
  savedProviderConfigs: {},
  workspaceFolder: vscodeState.workspaceFolder || (typeof window !== "undefined" ? window.WORKSPACE_FOLDER : "") || "",
  models: [],
  modelsByProvider: {},
  providerHealth: Object.create(null),
  isLoadingModels: false,
  modelContextWindows: {},
  modelModalities: {},
  isVsCode: typeof window !== "undefined" ? !!window.VSCODE : false,
  baseUrl: DEFAULT_BASE_URL,
  provider: "ollama",
  isOnline: false,
  apiKey: "",
  hasApiKey: false,
  settingsLoadedFromVscode: false,
  alwaysDecisions: {},
  pinnedModels: {},
  modelSearchFilter: "",
  openProviderGroups: {},
  mcpServers: [],
  subagentCountsBySession: {},
  loadingSubagents: {},
  loadingSubagentTraces: {},
  loadingConversationIds: {},
  loadingOlderConversationIds: {},
  sttState: {
    enabled: false,
    engine: "tinyasr",
    preload: true,
    modelPath: "",
    modelCached: false,
    modelLoaded: false,
    active: false
  },
  settings: {
    provider: "ollama",
    baseUrl: DEFAULT_BASE_URL,
    apiKey: "",
    model: "",
    apiType: "openai",
    reasoningEffort: "",
    maxIterations: 20,
    streaming: true,
    showThinking: true,
    autoScroll: true,
    confirmDangerous: true,
    enableStt: false,
    dictationEngine: "tinyasr",
    preloadDictationModel: true,
    dictationModelPath: "",
    enableTts: true,
    ttsRate: 1.0,
    ttsVoice: ""
  }
};

try {
  var storedPinned = typeof localStorage !== "undefined" ? localStorage.getItem("coderun_pinned_models") : null;
  if (storedPinned) state.pinnedModels = JSON.parse(storedPinned);
} catch (_) { state.pinnedModels = {}; }
try {
  var storedContext = typeof localStorage !== "undefined" ? localStorage.getItem("coderun_model_context_windows") : null;
  if (storedContext) state.modelContextWindows = JSON.parse(storedContext);
} catch (_) { state.modelContextWindows = {}; }
try {
  var storedModalities = typeof localStorage !== "undefined" ? localStorage.getItem("coderun_model_modalities") : null;
  if (storedModalities) state.modelModalities = JSON.parse(storedModalities);
} catch (_) { state.modelModalities = {}; }

export function defaultEsc(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
export var esc = (typeof window !== "undefined" && window.sharedEsc) ? window.sharedEsc : defaultEsc;

export function defaultGenId() {
  return "cr_" + Date.now() + "_" + Math.random().toString(36).slice(2, 10);
}
export var sharedGenId = (typeof window !== "undefined" && window.sharedGenId) ? window.sharedGenId : defaultGenId;

export var hooks = {};

// Encode both names so compatible providers with colons cannot collide.
export function modelMetadataKey(modelName, provider) {
  return JSON.stringify([provider || state.selectedProvider || state.provider || state.settings?.provider || 'ollama', modelName]);
}

// The provider may return only IDs or an older cached chat classification.
export function blockedChatModality(modelName, provider) {
  var modality = state.modelModalities?.[modelMetadataKey(modelName, provider)];
  if (modality === 'decision' || modality === 'embedding') return modality;
  if (modality && modality !== 'chat') return '';
  if (/^(?:subquadratic\/)?subq-snap-1\.3(?:$|:)/i.test(modelName || '')) return 'decision';
  if (/(?:^|[-_/])embed(?:dings?)?(?:[-_:/.]|$)|text-similarity|bge-/i.test(modelName || '')) return 'embedding';
  return '';
}

export function getPromptModality(model, provider) {
  var modality = state.modelModalities?.[modelMetadataKey(model, provider)];
  if (!modality) {
    if (/(?:^|[-_])video(?:[-_]|$)|sora|kling/i.test(model || '')) modality = 'video';
    else if (/(?:^|[-_])image(?:[-_]|$)|dall-?e|imagen|flux|stable-diffusion|sdxl/i.test(model || '')) modality = 'image';
  }
  return modality || 'chat';
}

export function getPromptPlaceholder(model, provider) {
  if (blockedChatModality(model, provider)) return 'Select a language model for chat...';
  var modality = getPromptModality(model, provider);
  if (modality === 'image') return 'Describe the image you want to generate...';
  if (modality === 'video') return 'Describe the video you want to generate...';
  return 'Ask anything...';
}

export function getModelContextWindow(modelName, provider) {
  if (!modelName || !state.modelContextWindows) return null;
  return state.modelContextWindows[modelMetadataKey(modelName, provider)] || null;
}

export function webviewAlert(message) {
  if (state.isVsCode && window.VSCODE_API) {
    window.VSCODE_API.postMessage({ type: "showAlert", message: message });
    return;
  }
  alert(message);
}

export function getDashboardModel() { return state.selectedModel; }

export function getDashboardProvider() {
  return state.selectedProvider || state.provider || (state.settings && state.settings.provider) || '';
}

export function getDashboardWorkspace() { return state.workspaceFolder; }

export function getDashboardBaseUrl() { return state.baseUrl; }

export function getDashboardAlwaysDecisions() { return state.alwaysDecisions || {}; }

export function getDashboardActiveConversationId() {
  return state.activeConversationId;
}

export function getDashboardConversations() {
  return state.conversations;
}
