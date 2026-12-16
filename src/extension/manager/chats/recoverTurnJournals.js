// ==========================================
// IDEMPOTENT REPLAY OF INTERRUPTED CHAT TURNS
// ==========================================
import * as lj from '../../repository/chats/journal/listTurnJournals.js';
import * as re from '../../repository/chats/journal/readTurnEvents.js';

// Replay only explicitly recorded messages and unmatched provider output.
export async function recoverTurnJournals(context, save, onlyFile) {
  var files = onlyFile ? [onlyFile] : await lj.listTurnJournals(context);
  var recovered = [];
  for (var file of files) {
    var messages = new Map();
    var partial = null;
    var id;
    var run;
    var finished = false;
    try {
      for await (var event of re.readTurnEvents(file)) {
        id = event.conversationId;
        run = event.runId;
        var data = event.payload;
        if (event.type === 'prompt' && data.msgId) messages.set(data.msgId, data);
        if (event.type === 'history') {
          for (var message of data) {
            if (message.msgId) messages.set(message.msgId, message);
            if (message.role === 'assistant' && message.iteration === partial?.iteration) partial = null;
          }
        }
        if (event.type === 'tool_result' && data.sessionId === id) {
          for (var pending of messages.values()) {
            if (pending.role !== 'tool' || pending.tool_call_id !== data.tcId) continue;
            pending.result = data.result;
            pending.content = data.result?.content ?? data.result?.output ?? JSON.stringify(data.result);
            pending.tool_name = data.toolName;
          }
        }
        if (event.type === 'chunk' && data.sessionId === id) {
          var chunk = data.chunk;
          if (!partial || partial.iteration !== data.iteration) {
            partial = { role: 'assistant', msgId: run + '-partial-' + data.iteration, runId: run,
              iteration: data.iteration, status: 'interrupted', content: '', thinking: '' };
          }
          if (chunk.content) partial.content += chunk.content;
          if (chunk.thinking) partial.thinking += chunk.thinking;
          if (chunk.thinkingKey) partial.thinkingKey = chunk.thinkingKey;
          if (chunk.signature) {
            partial.signatures ||= {};
            var index = chunk.blockIndex || 0;
            partial.signatures[index] = (partial.signatures[index] || '') + chunk.signature;
          }
        }
        if (event.type === 'committed') finished = true;
      }
    } catch (error) {
      // Keep the file for diagnosis. Never retire a damaged journal.
      console.error('[RECOVERY] Incomplete turn journal:', error.message);
      throw error;
    }
    if (partial && (partial.content || partial.thinking)) messages.set(partial.msgId, partial);
    if (!finished && messages.size) {
      var records = Array.from(messages.values());
      for (var record of records) {
        delete record.seq;
        if (record.result?.status === 'pending') record.result.status = 'interrupted';
      }
      var result = await save({ conversationId: id, delta: { upsertMessages: records } }, null, context);
      if (!result.ok || result.conflicts?.length) throw new Error('Unresolved history recovery for ' + id);
      for (var assignment of result.seqAssigns || []) {
        if (messages.has(assignment.msgId)) messages.get(assignment.msgId).seq = assignment.seq;
      }
      if (onlyFile) recovered = records;
    }
    if (id) await lj.markRecovered(file);
  }
  return recovered;
}
