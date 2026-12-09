// ==========================================
// OLLAMA RUNTIME CONTEXT WINDOW RESOLVER
// ==========================================

// Extract loaded runtime context_length for targetModel from Ollama /api/ps payload
export function extractContextFromPsPayload(psPayload, targetModel) {
  var models = psPayload && Array.isArray(psPayload.models) ? psPayload.models : [];
  var needle = String(targetModel || '').trim().toLowerCase();
  for (var i = 0; i < models.length; i++) {
    var entry = models[i];
    if (!entry || typeof entry !== 'object') continue;
    var entryName = String(entry.name || entry.model || '').toLowerCase();
    if (!needle || entryName === needle || entryName.indexOf(needle) === 0 || needle.indexOf(entryName) === 0) {
      var ctxLen = Number(entry.context_length);
      if (Number.isFinite(ctxLen) && ctxLen > 0) {
        return Math.floor(ctxLen);
      }
    }
  }
  return 0;
}

// Resolve Ollama context window using per-model setting or /api/ps runtime inspection (never trained show max)
export function resolveOllamaContextLimit(config, psPayload) {
  var cfg = config || {};
  var declared = Number(cfg.ollamaNumCtx || cfg.num_ctx || 0);
  var modelName = cfg.model || '';
  var apiMode = String(cfg.ollamaApiMode || 'openai-compatible').toLowerCase();

  // Model-scoped num_ctx declared by user works as exact budget for both native and declared compatible servers
  if (Number.isFinite(declared) && declared >= 1024) {
    return {
      window: Math.floor(declared),
      source: apiMode === 'native' ? 'native_options_num_ctx' : 'declared_num_ctx',
      numCtxToSend: apiMode === 'native' ? Math.floor(declared) : 0,
      unknownLocalContext: false,
      warning: ''
    };
  }

  // Native API with unset num_ctx defaults to known 8192 declared explicitly so model window is deterministic
  if (apiMode === 'native') {
    return {
      window: 8192,
      source: 'native_default_num_ctx',
      numCtxToSend: 8192,
      unknownLocalContext: false,
      warning: ''
    };
  }

  // Compatible /v1 endpoint inspects live /api/ps runtime context_length when model is loaded
  var psCtx = extractContextFromPsPayload(psPayload, modelName);
  if (psCtx >= 1024) {
    return {
      window: psCtx,
      source: 'ollama_api_ps',
      numCtxToSend: 0,
      unknownLocalContext: false,
      warning: ''
    };
  }

  // Fallback safely to 8192 with loud warning rather than risking silent truncation from /api/show max
  return {
    window: 8192,
    source: 'ollama_unknown_fallback',
    numCtxToSend: 0,
    unknownLocalContext: true,
    warning: '[COMPACTION] Unknown Ollama runtime context window for "' + (modelName || 'local model') + '"; assuming 8192. Set coderun.ollama.numCtx or load model so /api/ps reports runtime context_length.'
  };
}
