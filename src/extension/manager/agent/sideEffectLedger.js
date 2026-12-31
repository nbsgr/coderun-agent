// ==========================================
// PERSISTENT SIDE-EFFECT LEDGER SERVICE
// ==========================================

function ensureSideEffectState(sessionCtx) {
  if (!sessionCtx.sideEffectLedger || typeof sessionCtx.sideEffectLedger !== 'object') {
    sessionCtx.sideEffectLedger = { mcpEntities: {}, filesCreated: {}, mediaFiles: {} };
  }
  if (!sessionCtx.sideEffectLedger.mediaFiles) {
    sessionCtx.sideEffectLedger.mediaFiles = {};
  }
  return sessionCtx.sideEffectLedger;
}

// Record external MCP mutations, media screenshots, and workspace file side effects
export function recordSideEffectMutation(sessionCtx, toolName, args, result) {
  if (!sessionCtx || !toolName || (result && result.success === false)) return;
  var ledger = ensureSideEffectState(sessionCtx);
  var parsedArgs = args && typeof args === 'object' ? args : {};

  var mediaItems = (result && Array.isArray(result.mediaList) && result.mediaList.length > 0)
    ? result.mediaList
    : ((result && result.media) ? [result.media] : []);
  for (var mi = 0; mi < mediaItems.length; mi++) {
    if (mediaItems[mi] && mediaItems[mi].filePath) {
      ledger.mediaFiles[mediaItems[mi].filePath] = true;
    }
  }

  if (toolName === 'write_file' && parsedArgs.file_path && !(result && result.rejected)) {
    ledger.filesCreated[parsedArgs.file_path] = true;
  } else if ((toolName === 'delete_file' || toolName === 'delete_folder') && (parsedArgs.file_path || parsedArgs.folder_path)) {
    var removedPath = parsedArgs.file_path || parsedArgs.folder_path;
    delete ledger.filesCreated[removedPath];
    delete ledger.mediaFiles[removedPath];
    if (toolName === 'delete_folder') {
      for (var file of Object.keys(ledger.filesCreated)) {
        if (sessionCtx.executionBudget?.fileStamps?.get(file) === 'missing') delete ledger.filesCreated[file];
      }
    }
  } else if (toolName.indexOf('mcp__memory__create_entities') === 0 || toolName === 'create_entities') {
    var createdList = Array.isArray(parsedArgs.entities) ? parsedArgs.entities : [];
    for (var ci = 0; ci < createdList.length; ci++) {
      var entName = createdList[ci] && (createdList[ci].name || createdList[ci].id);
      if (entName) ledger.mcpEntities[entName] = true;
    }
  } else if (toolName.indexOf('mcp__memory__delete_entities') === 0 || toolName === 'delete_entities') {
    var delList = Array.isArray(parsedArgs.entityNames) ? parsedArgs.entityNames : (Array.isArray(parsedArgs.entities) ? parsedArgs.entities : []);
    for (var di = 0; di < delList.length; di++) {
      var delName = typeof delList[di] === 'string' ? delList[di] : (delList[di] && delList[di].name);
      if (delName) delete ledger.mcpEntities[delName];
    }
  }
}

// Return sorted arrays of still-persisted files, media artifacts, and MCP entities
export function summarizePersistedSideEffects(sessionCtx) {
  var ledger = (sessionCtx && sessionCtx.sideEffectLedger) ? sessionCtx.sideEffectLedger : { mcpEntities: {}, filesCreated: {}, mediaFiles: {} };
  return {
    persistedMcpEntities: Object.keys(ledger.mcpEntities || {}).sort(),
    persistedFiles: Object.keys(ledger.filesCreated || {}).sort(),
    persistedMediaFiles: Object.keys(ledger.mediaFiles || {}).sort()
  };
}
