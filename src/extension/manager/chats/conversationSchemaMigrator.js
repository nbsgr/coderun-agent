// ==========================================
// CONVERSATION SCHEMA MIGRATOR (V2)
// ==========================================

export var CURRENT_CHAT_SCHEMA_VERSION = 2;

// Normalize legacy tool call and tool result entries cleanly without data loss
function normalizeLegacyToolMessage(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  if (msg.role === 'tool') {
    var normalizedTool = Object.assign({}, msg);
    if (!normalizedTool.result && typeof normalizedTool.content === 'string') {
      var deniedLegacy = normalizedTool.content.indexOf('Permission denied by user') !== -1;
      normalizedTool.result = {
        content: normalizedTool.content,
        message: normalizedTool.content,
        success: !deniedLegacy
      };
      if (deniedLegacy && !normalizedTool.result.permissionRecord) {
        normalizedTool.result.permissionRecord = {
          id: normalizedTool.tool_call_id || 'perm_legacy',
          tool: normalizedTool.tool_name || '',
          decision: 'deny',
          always: false,
          autoResolved: false
        };
      }
    }
    return normalizedTool;
  }
  return msg;
}

// Upgrade a single conversation record to schemaVersion 2 non-destructively
function migrateSingleConversation(conv) {
  if (!conv || typeof conv !== 'object') return conv;
  var upgraded = Object.assign({}, conv);
  upgraded.schemaVersion = CURRENT_CHAT_SCHEMA_VERSION;
  if (Array.isArray(upgraded.messages)) {
    var nextMessages = [];
    for (var i = 0; i < upgraded.messages.length; i++) {
      nextMessages.push(normalizeLegacyToolMessage(upgraded.messages[i]));
    }
    upgraded.messages = nextMessages;
  } else {
    upgraded.messages = [];
  }
  return upgraded;
}

// Stamp and migrate serialized or parsed conversation collections to schemaVersion 2
export function migrateConversationsPayload(rawOrList) {
  var wasString = typeof rawOrList === 'string';
  var parsed = rawOrList;
  if (wasString) {
    try {
      parsed = JSON.parse(rawOrList || '[]');
    } catch (parseErr) {
      console.warn('[CHAT SCHEMA] Failed parsing stored conversations for migration:', parseErr ? parseErr.message : parseErr);
      return rawOrList;
    }
  }
  if (!Array.isArray(parsed)) return rawOrList;

  var migratedList = [];
  for (var i = 0; i < parsed.length; i++) {
    migratedList.push(migrateSingleConversation(parsed[i]));
  }
  return wasString ? JSON.stringify(migratedList) : migratedList;
}
