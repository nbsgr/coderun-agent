// permissions.js — Permission handling for dangerous tools
// Supports per-call Allow/Deny AND chat-scoped "Always Allow" / "Always Deny"
// decisions isolated per session.

import * as toolRegistry from './toolRegistry.js';
import * as sc from './permissionScope.js';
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

// A reconnect can reuse the same server and tool names with a different handler.
var registrations = new WeakMap();
var nextRegistration = 0;

function registrationId(name) {
  var tool = toolRegistry.get(name);
  if (tool?.metadata?.category !== 'mcp') return 0;
  if (!registrations.has(tool)) registrations.set(tool, ++nextRegistration);
  return registrations.get(tool);
}

// Remember a decision for a given tool in the specified chat session only.
export function setAlwaysDecision(toolName, decision, sessionId, args) {
  var canonicalTool = canonicalizeToolName(toolName);
  if (!canonicalTool || (decision !== 'allow' && decision !== 'deny')) return;
  rememberDecision(canonicalTool, decision, sessionId, sc.permissionScope(args));
}

function rememberDecision(tool, decision, sessionId, scope) {
  var decisions = getSessionDecisions(sessionId);
  if (decision === 'deny') {
    decisions[tool] = 'deny';
    return;
  }
  var registration = registrationId(tool);
  if (decisions[tool]?.registration !== registration) {
    decisions[tool] = { registration, scopes: new Set() };
  }
  decisions[tool].scopes.add(scope);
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

export function getAlwaysDecision(toolName, sessionId, args) {
  var canonicalTool = canonicalizeToolName(toolName);
  var sDecisions = getSessionDecisions(sessionId);
  var decision = sDecisions[canonicalTool];
  if (decision === 'deny') return 'deny';
  return decision?.registration === registrationId(canonicalTool) && decision.scopes.has(sc.permissionScope(args)) ? 'allow' : null;
}

// Children inherit restrictions only. Grants stay with the requesting chat.
export function getRequestDecision(toolName, args, sessionId, parentSessionId) {
  if (parentSessionId && getAlwaysDecision(toolName, parentSessionId, args) === 'deny') return 'deny';
  return getAlwaysDecision(toolName, sessionId, args);
}

export function listAlwaysDecisions(sessionId) {
  var sDecisions = getSessionDecisions(sessionId);
  var out = {};
  for (var k in sDecisions) {
    if (sDecisions[k] === 'deny') out[k] = 'deny';
    else if (sDecisions[k].registration === registrationId(k)) out[k] = 'allow';
  }
  return out;
}

export function resetChatDecisions(sessionId) {
  ps.clearSessionDecisionMap(sessionId);
}

// Request user permission with a 5-minute timeout.
export function requestPermission(toolName, args, id, sendEvent, sessionId, parentSessionId, requestId) {
  var chatDecision = getRequestDecision(toolName, args, sessionId, parentSessionId);
  if (chatDecision === 'allow') return Promise.resolve(true);
  if (chatDecision === 'deny') return Promise.resolve(false);

  var key = JSON.stringify([sessionId || 'default', id]);
  function permissionPromise(resolve) {
    if (pendingPermissions[key]) {
      clearTimeout(pendingPermissions[key].timer);
      try {
        pendingPermissions[key].resolve(false);
      } catch (dupErr) {
        console.debug('[PERMISSIONS] Cleared duplicate pending permission:', dupErr ? dupErr.message : dupErr);
      }
      delete pendingPermissions[key];
      // A legacy caller without a fresh challenge cannot safely replace a prompt.
      if (!requestId) {
        resolve(false);
        return;
      }
    }

    var timer = setTimeout(function onPermissionTimeout() {
      if (pendingPermissions[key]) {
        console.warn('[PERMISSIONS] Request timed out for tool:', toolName, 'id:', id);
        ps.recordCallOutcome(id, { decision: 'cancelled', always: false, autoResolved: false, timedOut: true }, sessionId || 'default');
        delete pendingPermissions[key];
        resolve(false);
      }
    }, PERMISSION_TIMEOUT_MS);

    pendingPermissions[key] = {
      id: id,
      requestId,
      resolve: resolve,
      timer: timer,
      sessionId: sessionId || 'default',
      parentSessionId: parentSessionId || null,
      alias: toolName,
      registration: registrationId(toolName),
      scope: sc.permissionScope(args),
      toolName: canonicalizeToolName(toolName)
    };
  }

  return new Promise(permissionPromise);
}

// Resolve a pending permission request.
export function resolvePermission(id, approved, options, sessionId) {
  options = options || {};

  var callerSid = (sessionId && sessionId !== 'default')
    ? sessionId
    : ((options.sessionId && options.sessionId !== 'default') ? options.sessionId : null);

  var key = JSON.stringify([callerSid || 'default', id]);
  var entry = pendingPermissions[key];
  if (!entry) {
    // A parent may resolve a single unambiguous child request.
    var otherSession = false;
    for (var candidate in pendingPermissions) {
      var pending = pendingPermissions[candidate];
      if (pending.id !== id) continue;
      otherSession = true;
      if (!callerSid || pending.parentSessionId !== callerSid) continue;
      if (entry) return false;
      key = candidate;
      entry = pending;
    }
    if (!entry && otherSession) return false;
  }
  var toolName = canonicalizeToolName((entry && entry.toolName) || options.toolName || options.tool);
  if (entry) {
    if (entry.requestId !== options.requestId) return false;
    if (entry.requestId && callerSid && entry.sessionId !== callerSid) return false;
    var entrySid = entry.sessionId || 'default';
    var isMatchingSession = entrySid === (callerSid || 'default')
      || (callerSid && entry.parentSessionId && entry.parentSessionId === callerSid)
      || (!callerSid && entrySid === 'default');
    if (!isMatchingSession) {
      console.warn('[PERMISSIONS] Cross-session resolve attempt rejected. Request session:', entry.sessionId, 'Caller session:', callerSid || 'default');
      return false;
    }
    clearTimeout(entry.timer);
    delete pendingPermissions[key];
    // Another prompt may have denied this action while the card was open.
    if (canonicalizeToolName(entry.alias) !== entry.toolName || entry.registration !== registrationId(entry.alias)
        || getRequestDecision(entry.toolName, {}, entrySid, entry.parentSessionId) === 'deny') {
      ps.recordCallOutcome(id, { decision: 'cancelled', always: false, cancelled: true }, entrySid);
      entry.resolve(false);
      return false;
    }
    if (options.always && toolName) {
      // Scope always-decision cleanly to entry's session without escalating to parent or siblings
      rememberDecision(toolName, approved ? 'allow' : 'deny', entrySid, entry.scope);
    }
    ps.recordCallOutcome(id, {
      decision: approved ? (options.always ? 'always-allow' : 'allow') : (options.always ? 'always-deny' : 'deny'),
      always: Boolean(options.always),
      autoResolved: false
    }, entry.sessionId);
    entry.resolve(approved);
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
      ps.recordCallOutcome(entry.id, { decision: 'cancelled', always: false, autoResolved: false, cancelled: true }, entry.sessionId);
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
    ps.recordCallOutcome(entry.id, { decision: 'cancelled', always: false, autoResolved: false, cancelled: true }, entry.sessionId);
    try {
      entry.resolve(false);
    } catch (cancelAllErr) {
      console.debug('[PERMISSIONS] Cancel all fallback:', cancelAllErr ? cancelAllErr.message : cancelAllErr);
    }
    delete pendingPermissions[id];
  }
}
