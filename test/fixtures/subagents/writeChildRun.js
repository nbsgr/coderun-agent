// ==========================================
// WRITE A REAL DELEGATED TURN IN AN ISOLATED PROCESS
// ==========================================
import * as fs from 'node:fs/promises';
import * as cr from 'node:crypto';
import * as at from 'node:assert/strict';
import * as sm from '../../../src/extension/agents/subagents/subagentManager.js';
import * as ar from '../../../src/extension/agents/orchestration/agent.js';
import * as oj from '../../../src/extension/repository/chats/journal/openTurnJournal.js';
import * as vt from '../../../src/extension/manager/chats/commit/verifyTurn.js';
import * as js from '../../../src/extension/repository/chats/jsonlChatStore.js';
import * as tl from '../../../src/extension/tools/tools.js';
import * as th from '../../../src/extension/manager/chats/trackTurnHistory.js';
import * as fx from './streamChild.js';

var root = process.env.HOME;
var parent = 'cr_restart';
var context = { globalStorageUri: { fsPath: root } };
var journal = await oj.openTurnJournal(context, parent, cr.randomUUID());
var capture = { id: parent, journal, messages: new Map() };
var responses = 0;
function sendEvent(event) {
  if (event.type === 'tool_result' && event.tool === 'subagent_response') responses++;
  if (event.type === 'chat_history_update' && event.sessionId === parent) th.trackTurnHistory(capture, { ...event });
}
async function allow() {
  return process.argv[2] !== 'denied' || arguments[0] !== 'read_file';
}

await fs.writeFile(root + '/sample.txt', 'X'.repeat(85000) + 'tail');
tl.registerAllTools();
sm.initializePersistence(context);
sm.setAgentRunner(ar.runAgent);
globalThis.fetch = fx.streamChild;
var prompt = { role: 'user', kind: 'user', content: 'delegate', msgId: 'prompt' };
journal.record('prompt', prompt);
await journal.flush();
await ar.runAgent(prompt.content, 'fixture', root, [], {
  provider: 'ollama', model: 'fixture', baseUrl: 'https://offline.invalid', contextWindow: 32768, enableTools: true
}, sendEvent, allow, { sessionId: parent, journal, promptId: prompt.msgId, signal: new AbortController() });
await journal.flush();
var rows = [prompt, ...capture.messages.values()];
vt.verifyTurn(rows, journal.manifest);
at.equal(responses, 1);
var iterations = [];
for (var row of rows) {
  if (row.role === 'assistant' && row.iteration) iterations.push(row.iteration);
}
at.deepEqual(iterations, process.argv[2] === 'wait' ? [1, 2] : [1, 2, 3]);
await js.writeFullJsonlConversation(root, { id: parent, title: 'test', messages: rows });
await journal.close(true);
