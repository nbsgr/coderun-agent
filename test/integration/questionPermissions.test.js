import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as tools from '../../src/extension/tools/tools.js';
import * as tr from '../../src/extension/tools/toolRegistry.js';
import * as te from '../../src/extension/tools/toolExecutor.js';
import * as modes from '../../src/extension/tools/permissionModes.js';
import * as pm from '../../src/extension/tools/permissions.js';
import * as qm from '../../src/extension/tools/questionManager.js';
import * as rt from '../../src/extension/agents/state/runtime.js';

tools.registerAllTools();
var aliases = ['ask_question', 'ask_user_question', 'ask_user'];
var choices = ['askFirst', 'autoRead', 'autoEdit', 'fullAccess'];

async function questionDispatch() {
  var parent = 'question-parent';
  var child = 'question-child';
  var identity = { agentType: 'subagent', parentSessionId: parent, rootSessionId: parent, name: 'Reviewer' };
  rt.initAgentIdentity(identity, child);
  var prompts = 0;
  var questions = [];
  var sequence = 0;
  function deny() {
    prompts++;
    return false;
  }
  function receive(event) {
    if (event.type !== 'ask_question') return;
    questions.push(event);
    qm.resolveQuestion(event.id, 'Yes', parent);
  }
  async function run(id, name) {
    var args = { question: 'Continue?', options: ['Yes', 'No'] };
    var call = { id: 'question-' + ++sequence, function: { name, arguments: JSON.stringify(args) } };
    var ctx = { config: { confirmDangerous: true }, agentIdentity: id === child ? identity : null };
    var response = await te.executeSingleToolCall('', id, 1, receive, deny, '', [], ctx, call, 0);
    return response.result;
  }
  for (var mode of choices) {
    at.ok(modes.setPermissionMode(parent, mode));
    var release = modes.reserveMode(parent);
    var detach = modes.reserveMode(parent, null, child);
    try {
      for (var id of [parent, child]) {
        for (var name of aliases) {
          var before = questions.length;
          var result = await run(id, name);
          at.equal(result.success, true);
          at.equal(result.answer, 'Yes');
          at.equal(result.permissionRecord, undefined);
          at.equal(questions.length, before + 1);
          at.equal(questions.at(-1).sessionId, id);
          if (id === child) at.equal(questions.at(-1).subagentName, 'Reviewer');
          at.equal(qm.listPendingQuestions(id).length, 0);
          at.equal(modes.toolPolicy(id, 'run_terminal', { command: 'npm test' }), mode === 'fullAccess' ? 'allow' : 'ask');
        }
      }
      pm.setAlwaysDecision('ask_user', 'deny', parent);
      at.equal((await run(child, 'ask_user_question')).denied, true);
      at.equal((await run(parent, 'ask_question')).denied, true);
    } finally {
      pm.resetChatDecisions(parent);
      qm.cancelSessionQuestions(parent);
      qm.cancelSessionQuestions(child);
      detach();
      release();
    }
  }
  at.equal(questions.length, 24);
  at.equal(prompts, 0);
}

function sessionTools() {
  var id = 'session-tool-modes';
  var remote = 'mcp__sample__ask_user';
  async function* sample() {
    yield { type: 'tool_result', success: true };
  }
  tr.register({ name: remote, aliases: ['ask_user'], handler: sample, metadata: { category: 'mcp', readOnly: true } });
  try {
    for (var mode of choices) {
      modes.setPermissionMode(id, mode);
      for (var name of ['speak', 'ask_question', 'get_current_datetime', 'create_plan', 'update_plan',
        'discover_tools', 'subagent_status', 'subagents_list', 'wait_for_subagent']) {
        at.equal(modes.toolPolicy(id, name, {}), 'allow', name);
      }
      for (var other of [remote, 'ask_user', 'spawn_subagent', 'stop_subagent', 'resume_subagent', 'pause_subagent',
        'recall_attachment', 'web_request', 'generate_image', 'install_mcp_package', 'terminal_input']) {
        at.equal(modes.toolPolicy(id, other, {}), mode === 'fullAccess' ? 'allow' : 'ask', other);
      }
    }
  } finally {
    tr.unregister(remote);
  }
  modes.setPermissionMode(id, 'askFirst');
  at.equal(modes.toolPolicy(id, 'ask_user', {}), 'allow');
}

ts.test('questions and aliases go directly to the user in all modes and child sessions', questionDispatch);
ts.test('session tools skip approval without granting MCP or operational tools an exemption', sessionTools);
