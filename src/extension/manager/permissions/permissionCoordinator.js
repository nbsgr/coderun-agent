// permissionCoordinator.js
// Coordinates interactive tool permission prompts, responses, and session decision state.
// Pure functions, traditional function declarations only.

import * as cr from 'node:crypto';
import * as tr from '../../tools/toolRegistry.js';
import * as pm from '../../tools/permissions.js';
import * as ps from '../../repository/permissions/permissionDecisionStore.js';
import * as sb from '../../agents/subagents/subagentManager.js';
import * as wr from '../../controller/ipc/webviewResponder.js';
import * as csv from '../chats/conversationsService.js';

// ==========================================
// TOOL PERMISSION COORDINATION
// ==========================================

export function handleAskPermission(webview, toolName, args, id, sessionId, parentSessionId) {
  var sid = sessionId || 'default';
  var parentSid = parentSessionId || null;
  var subagentRec = null;
  try {
    subagentRec = sb.getSubagent(sid, parentSid);
    if (subagentRec && subagentRec.parentSessionId) {
      parentSid = subagentRec.parentSessionId;
    }
  } catch (subErr) {
    console.debug('[PERMISSION] Could not query subagent record for ' + sid + ':', subErr ? subErr.message : subErr);
  }

  var tool = tr.get(toolName);
  var displayName = tool?.metadata?.category === 'mcp' ? tool.name : toolName;
  var chatDecision = pm.getRequestDecision(toolName, args, sid, parentSid);

  if (chatDecision) {
    ps.recordCallOutcome(id, {
      decision: chatDecision === 'allow' ? 'auto-allow' : 'auto-deny',
      always: true,
      autoResolved: true,
      subagentName: subagentRec && subagentRec.identity ? subagentRec.identity.name : null,
      subagentRole: subagentRec && subagentRec.identity ? subagentRec.identity.role : null
    }, sid);
    wr.postWebviewMessage(webview, {
      type: 'agentEvent',
      event: {
        type: 'requestPermission',
        tool: displayName,
        arguments: args,
        id: id,
        sessionId: sid,
        parentSessionId: parentSid,
        autoResolved: true,
        decision: chatDecision,
        subagentName: subagentRec && subagentRec.identity ? subagentRec.identity.name : null,
        subagentRole: subagentRec && subagentRec.identity ? subagentRec.identity.role : null,
        agentType: subagentRec ? 'subagent' : 'main'
      }
    }, '[PERMISSION]');
    return Promise.resolve(chatDecision === 'allow');
  }

  // Register before dispatch so an immediate response cannot outrun registration.
  var requestId = cr.randomUUID();
  var pending = pm.requestPermission(toolName, args, id, null, sid, parentSid, requestId);
  wr.postWebviewMessage(webview, {
    type: 'agentEvent',
    event: {
      type: 'requestPermission',
      requestId,
      tool: displayName,
      arguments: args,
      id: id,
      sessionId: sid,
      parentSessionId: parentSid,
      subagentName: subagentRec && subagentRec.identity ? subagentRec.identity.name : null,
      subagentRole: subagentRec && subagentRec.identity ? subagentRec.identity.role : null,
      agentType: subagentRec ? 'subagent' : 'main'
    }
  }, '[PERMISSION]');
  // Only the original host promise can settle the matching card, including timeouts.
  function acknowledgePermission(approved) {
    wr.postWebviewMessage(webview, {
      type: 'permissionSettled', requestId, sessionId: sid, toolCallId: id, approved
    }, '[PERMISSION]');
    return approved;
  }
  return pending.then(acknowledgePermission);
}

export function respondToPermission(message, webview) {
  var accepted = resolvePermissionDecision(message);
  if (!accepted && webview) wr.postWebviewMessage(webview, {
    type: 'permissionSettled', requestId: message.requestId, sessionId: message.sessionId,
    toolCallId: message.toolCallId, rejected: true
  }, '[PERMISSION]');
  return accepted;
}

export function resolvePermissionDecision(message) {
  var respSessionId = message.sessionId || message.conversationId || 'default';
  var parentSid = message.parentSessionId || null;
  try {
    var subagentRec = sb.getSubagent(respSessionId, parentSid);
    if (subagentRec && subagentRec.parentSessionId) {
      parentSid = subagentRec.parentSessionId;
    }
  } catch (subErr) {
    console.debug('[PERMISSION] Subagent lookup error on permission response:', subErr ? subErr.message : subErr);
  }

  if (!message.requestId) return false;
  var accepted = pm.resolvePermission(
    message.toolCallId,
    message.approved === true,
    {
      requestId: message.requestId,
      always: message.always === true,
      tool: message.tool,
      toolName: message.tool,
      sessionId: respSessionId,
      parentSessionId: parentSid
    },
    respSessionId
  );

  if (!accepted) return false;
  // Flush dirty chat state immediately upon permission decision so crashes cannot lose approved/denied side-effects (A8)
  csv.markConversationDirty(respSessionId);
  csv.flushDirtyConversations().catch(function onPermFlushErr(err) {
    console.debug('[PERMISSION] Immediate conversation flush skipped:', err ? err.message : err);
  });
  return true;
}

export function clearPermissionDecisions(message, webview) {
  var clearSessionId = message.sessionId || message.conversationId;
  if (!clearSessionId) return;
  if (message.tool) {
    pm.clearAlwaysDecision(message.tool, clearSessionId);
  } else {
    pm.clearAlwaysDecision(null, clearSessionId);
  }
  wr.postWebviewMessage(webview, {
    type: 'permissionState',
    decisions: pm.listAlwaysDecisions(clearSessionId)
  }, '[PERMISSION]');
}
