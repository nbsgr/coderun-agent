import * as vs from 'vscode';
import { isDeepStrictEqual } from 'node:util';
import * as cr from 'node:crypto';
import * as chats from './conversationsService.js';
import * as runs from './chatAgentRunner.js';

export function boundaries(messages) {
  var pending = new Set();
  var points = [];
  var paired = true;
  for (var i = 0; i < messages.length; i++) {
    var msg = messages[i];
    for (var call of msg.tool_calls || []) {
      if (!call.id || pending.has(call.id)) paired = false;
      pending.add(call.id);
    }
    if (msg.role === 'tool' && (!pending.delete(msg.tool_call_id) || msg.result?.status === 'pending')) paired = false;
    if (!paired || pending.size || msg.turnError || msg.interrupted || msg.role !== 'assistant' || msg.tool_calls?.length) continue;
    points.push({ index: i, label: '#' + (i + 1) + ' ' + String(msg.content || 'Assistant').split('\n')[0] });
  }
  return points;
}

export function prefix(source, end) {
  var messages = [];
  for (var row of source.messages.slice(0, end + 1)) {
    var copy = { role: row.role, msgId: cr.randomUUID(), content: row.content };
    for (var name of ['kind','model','provider','timestamp','images','image','imageNames','attachments','tool_calls','tool_call_id','tool_name','name','thinking','thinkingKey','signatures']) {
      if (row[name] !== undefined) copy[name] = row[name];
    }
    for (var field of ['image', 'images', 'attachments']) {
      if (row.fieldRefs?.[field]) throw new Error('Load the archived attachments before branching.');
      if (copy[field] == null) continue;
      copy[field] = structuredClone(copy[field]);
      copy.attachmentOwner = copy.msgId;
    }
    if (row.role === 'tool' && !copy.content && row.result) copy.content = row.result.content || row.result.message || '';
    if (row.completionEvidence) {
      copy.completionEvidence = structuredClone(row.completionEvidence);
      copy.completionEvidence.verified = false;
      copy.completionEvidence.taskStatus = 'historical';
      for (var check of copy.completionEvidence.verification?.checks || []) {
        check.stale = true;
        if (check.status === 'passed') check.status = 'stale';
      }
      if (copy.completionEvidence.verification) copy.completionEvidence.verification.passed = false;
    }
    messages.push(copy);
  }
  return messages;
}

export async function branch(ctx) {
  try {
    var id = ctx.message.conversationId;
    if (!id || runs.isSessionRunning(id)) throw new Error('Finish the active turn before branching.');
    await chats.flushDirtyConversations(ctx.context);
    var source = await chats.loadCanonicalConversationForRange(ctx.context, id);
    if (!source) throw new Error('Conversation unavailable.');
    var choices = boundaries(source.messages);
    if (!choices.length) throw new Error('No completed assistant response to branch from.');
    var selected = await vs.window.showQuickPick(choices.reverse(), { title: 'Branch conversation · files stay unchanged' });
    if (!selected) return;
    var latest = await chats.loadCanonicalConversationForRange(ctx.context, id);
    if (runs.isSessionRunning(id) || !latest || latest.revision !== source.revision) throw new Error('Chat changed. Select the branch point again.');
    var messages = prefix(source, selected.index);
    var branchId = cr.randomUUID();
    var result = await chats.saveConversationDeltaOnHost({ conversationId: branchId, delta: {
      title: 'Branch · ' + source.title + ' #' + (selected.index + 1), model: source.model, provider: source.provider,
      upsertMessages: messages, branchOrigin: { id, message: source.messages[selected.index].msgId }
    } }, null, ctx.context);
    if (!result.ok || result.conflicts?.length) throw new Error(result.error || 'Branch creation failed.');
    var saved = await chats.loadCanonicalConversationForRange(ctx.context, branchId);
    if (!saved || saved.messages.length !== messages.length) throw new Error('The new conversation could not be verified. The original is unchanged.');
    for (var i = 0; i < messages.length; i++) {
      for (var field of ['image', 'images', 'attachments']) {
        if (!isDeepStrictEqual(messages[i][field], saved.messages[i][field])) throw new Error('Branch attachment verification failed.');
      }
    }
    await chats.requestConversations(ctx.webview, ctx.context);
    vs.window.showInformationMessage('Branch saved to chat history. Both conversations share the same workspace.');
  } catch (error) { vs.window.showErrorMessage(error.message); }
}
