// permissions.js — Permission handling for dangerous tools
// Supports per-call Allow/Deny AND chat-scoped "Always Allow" / "Always Deny"
// decisions isolated per session.

import * as toolRegistry from './toolRegistry.js';
import * as ps from '../repository/permissions/permissionDecisionStore.js';

var pendingPermissions = ps.getPendingPermissionsMap(); // id -> { resolve, timer, sessionId, parentSessionId, toolName }
var PERMISSION_TIMEOUT_MS = 300000; // 5 minutes (300s) timeout to allow ample time for user review

function canonicalizeToolName(toolName) {
  if (!toolName) return '';
  try {
    return toolRegistry.resolveAlias(toolName) || toolName;
  } catch (aliasErr) {
    console.debug('[PERMISSIONS] Tool alias resolution fallback:', aliasErr ? aliasErr.message : aliasErr);
    return toolName;
  }
}

export function setExtensionContext(context) {
  if (context && context.globalState) {
    try {
      context.globalState.update('coderun_permission_decisions', '{}');
    } catch (ctxErr) {
      console.debug('[PERMISSIONS] Context reset fallback:', ctxErr ? ctxErr.message : ctxErr);
    }
  }
}

function getSessionDecisions(sessionId) {
  return ps.getSessionDecisionMap(sessionId);
}

// Remember a decision for a given tool in the specified chat session only.
export function setAlwaysDecision(toolName, decision, sessionId) {
  var canonicalTool = canonicalizeToolName(toolName);
  if (!canonicalTool || (decision !== 'allow' && decision !== 'deny')) return;
  var sDecisions = getSessionDecisions(sessionId);
  sDecisions[canonicalTool] = decision;
}

export function clearAlwaysDecision(toolName, sessionId) {
  var canonicalTool = canonicalizeToolName(toolName);
  if (!sessionId || !canonicalTool) {
    ps.clearSessionDecisionMap(sessionId);
  } else if (ps.hasSessionDecisionMap(sessionId)) {
    var sDecisions = getSessionDecisions(sessionId);
    delete sDecisions[canonicalTool];
    if (toolName && toolName !== canonicalTool) {
      delete sDecisions[toolName];
    }
  }
}

export function getAlwaysDecision(toolName, sessionId) {
  var canonicalTool = canonicalizeToolName(toolName);
  var sDecisions = getSessionDecisions(sessionId);
  return sDecisions[canonicalTool] || (toolName ? sDecisions[toolName] : null) || null;
}

export function listAlwaysDecisions(sessionId) {
  var sDecisions = getSessionDecisions(sessionId);
  var out = {};
  for (var k in sDecisions) {
    out[k] = sDecisions[k];
  }
  return out;
}

export function resetChatDecisions(sessionId) {
  ps.clearSessionDecisionMap(sessionId);
}

// Request user permission with a 5-minute timeout.
export function requestPermission(toolName, args, id, sendEvent, sessionId, parentSessionId) {
  var chatDecision = getAlwaysDecision(toolName, sessionId);
  if (!chatDecision && parentSessionId) {
    chatDecision = getAlwaysDecision(toolName, parentSessionId);
  }
  if (chatDecision === 'allow') return Promise.resolve(true);
  if (chatDecision === 'deny') return Promise.resolve(false);

  function permissionPromise(resolve) {
    if (pendingPermissions[id]) {
      clearTimeout(pendingPermissions[id].timer);
      try {
        pendingPermissions[id].resolve(false);
      } catch (dupErr) {
        console.debug('[PERMISSIONS] Cleared duplicate pending permission:', dupErr ? dupErr.message : dupErr);
      }
      delete pendingPermissions[id];
    }

    var timer = setTimeout(function onPermissionTimeout() {
      if (pendingPermissions[id]) {
        console.warn('[PERMISSIONS] Request timed out for tool:', toolName, 'id:', id);
        ps.recordCallOutcome(id, { decision: 'cancelled', always: false, autoResolved: false, timedOut: true });
        delete pendingPermissions[id];
        resolve(false);
      }
    }, PERMISSION_TIMEOUT_MS);

    pendingPermissions[id] = {
      resolve: resolve,
      timer: timer,
      sessionId: sessionId || 'default',
      parentSessionId: parentSessionId || null,
      toolName: canonicalizeToolName(toolName)
    };
  }

  return new Promise(permissionPromise);
}

// Resolve a pending permission request.
export function resolvePermission(id, approved, options, sessionId) {
  options = options || {};
  var entry = pendingPermissions[id];
  var toolName = canonicalizeToolName(options.toolName || options.tool || (entry && entry.toolName));
  var callerSid = (sessionId && sessionId !== 'default')
    ? sessionId
    : ((options.sessionId && options.sessionId !== 'default') ? options.sessionId : null);

  if (entry) {
    var entrySid = entry.sessionId || 'default';
    var isMatchingSession = entrySid === (callerSid || 'default')
      || (callerSid && entry.parentSessionId && entry.parentSessionId === callerSid)
      || (!callerSid && entrySid === 'default');
    if (!isMatchingSession) {
      console.warn('[PERMISSIONS] Cross-session resolve attempt rejected. Request session:', entry.sessionId, 'Caller session:', callerSid || 'default');
      return false;
    }
    clearTimeout(entry.timer);
    delete pendingPermissions[id];
    if (options.always && toolName) {
      // Scope always-decision cleanly to entry's session without escalating to parent or siblings
      setAlwaysDecision(toolName, approved ? 'allow' : 'deny', entry.sessionId || callerSid || 'default');
    }
    ps.recordCallOutcome(id, {
      decision: approved ? (options.always ? 'always-allow' : 'allow') : (options.always ? 'always-deny' : 'deny'),
      always: Boolean(options.always),
      autoResolved: false
    });
    entry.resolve(approved);
    return true;
  }
  if (options.always && toolName && callerSid) {
    setAlwaysDecision(toolName, approved ? 'allow' : 'deny', callerSid);
    return true;
  }
  return false;
}

export function cancelAllPermissions() {
  cancelAllPending();
}

export function cancelSessionPending(sessionId) {
  var sid = sessionId || 'default';
  for (var id in pendingPermissions) {
    var entry = pendingPermissions[id];
    if (entry.sessionId === sid || entry.parentSessionId === sid) {
      clearTimeout(entry.timer);
      ps.recordCallOutcome(id, { decision: 'cancelled', always: false, autoResolved: false, cancelled: true });
      try {
        entry.resolve(false);
      } catch (cancelErr) {
        console.debug('[PERMISSIONS] Cancel pending fallback:', cancelErr ? cancelErr.message : cancelErr);
      }
      delete pendingPermissions[id];
    }
  }
}

export function cancelAllPending() {
  for (var id in pendingPermissions) {
    var entry = pendingPermissions[id];
    clearTimeout(entry.timer);
    ps.recordCallOutcome(id, { decision: 'cancelled', always: false, autoResolved: false, cancelled: true });
    try {
      entry.resolve(false);
    } catch (cancelAllErr) {
      console.debug('[PERMISSIONS] Cancel all fallback:', cancelAllErr ? cancelAllErr.message : cancelAllErr);
    }
    delete pendingPermissions[id];
  }
}
