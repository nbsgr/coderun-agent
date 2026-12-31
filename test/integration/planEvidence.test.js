// ==========================================
// EXPLICIT PLAN PROGRESS AND INDEPENDENT CHECK RESULTS
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as rt from '../../src/extension/agents/state/runtime.js';
import * as tl from '../../src/extension/tools/tools.js';
import * as gc from '../../src/extension/manager/agent/guardedToolCall.js';
import * as ml from '../../src/extension/manager/agent/mutationLedger.js';
import * as pp from '../../src/extension/manager/agent/planProgressSync.js';
import * as sb from '../../src/extension/manager/subagents/sharedExecutionBudget.js';
import * as eo from '../../src/extension/manager/agent/executionOutcome.js';
import * as td from '../../src/UI/manager/planning/todosPanelRenderer.js';
import * as pb from '../../src/extension/agents/prompt/promptBuilder.js';
import * as ti from '../../src/UI/manager/tools/toolInputBlockUpdater.js';
import * as um from '../../src/UI/manager/tools/unifiedToolMediaRenderer.js';

tl.registerAllTools();

async function executionOrder() {
  for (var agentType of ['root', 'subagent']) {
    var wire = await pb.buildMessages('Run a tool tour', { agentType });
    at.match(wire[0].content, /Execute the first item before calling/);
    at.match(wire[0].content, /Never batch it with the work/);
    at.doesNotMatch(wire[0].content, /mark the next task/);
  }
  var id = 'tour-order';
  var ctx = { config: {}, executionBudget: sb.create({}) };
  var initial = [
    '- [ ] 1 Inspect available safe tool surfaces and create disposable sandbox demo assets',
    '- [ ] 2 Demonstrate file operations and terminal execution, including an interactive prompt',
    '- [ ] 3 Demonstrate both subagent launch modes and browser form filling in VS Code and Puppeteer',
    '- [ ] 4 Verify outcomes, clean up temporary artifacts, and summarize coverage'
  ].join('\n');
  var requested = initial.replace('[ ] 1', '[x] 1').replace('[ ] 2', '[/] 2');
  var panel = { style: {}, dataset: {}, querySelector: header };
  var events = [];
  var calls = 0;
  function header() { return {}; }
  function receive(event) {
    if (!['plan_created', 'plan_updated'].includes(event.type)) return;
    events.push(event.plan);
    td.renderTodos({ todosPanel: panel }, event.plan);
  }
  function allow() { return true; }
  async function run(name, plan, size) {
    var call = { id: 'tour_' + ++calls, function: { name, arguments: { plan } } };
    var output = await gc.executeSingleToolCall('', id, calls, receive, allow, '', [], ctx, call, 0, null, size);
    pp.recordPlanUpdates(ctx, [output]);
    return output.result;
  }
  await run('create_plan', initial, 1);
  ml.observe(ctx, 'mcp__custom__prepare', {}, { success: true }, 'prepare', false, true);
  at.match((await run('update_plan', requested, 2)).message, /inspect the tool results/i);
  at.equal(events.length, 1);
  at.match(panel.innerHTML, /Todos \(0\/4\)/);
  var applied = await run('update_plan', requested, 1);
  at.equal(applied.plan, requested);
  at.equal(applied.pending_evidence, undefined);
  at.equal(events.at(-1), requested);
  at.equal(rt.getCurrentPlan(id).rawPlan, requested);
  at.match(panel.innerHTML, /Todos \(1\/4\)/);
  var container = { style: {} };
  um.renderToolResultContent(container, 'update_plan', 'success', applied, applied.plan);
  at.match(container.innerHTML, /Applied plan/);
  at.match(container.innerHTML, /\[x\] 1 Inspect/);
  at.match(ti.inputMarkup('update_plan', requested), /Requested plan/);
  var incomplete = await run('update_plan', '- [x] 1 Inspect', 1);
  at.equal(incomplete.success, false);
  at.match(incomplete.message, /omitted/);
  at.equal(rt.getCurrentPlan(id).rawPlan, requested);
  var next = requested.replace('[/] 2', '[x] 2').replace('[ ] 3', '[x] 3');
  ml.observe(ctx, 'mcp__lab__exercise', {}, { success: true }, 'exercise', false, true);
  at.equal((await run('update_plan', next, 1)).plan, next);
  at.match(panel.innerHTML, /Todos \(3\/4\)/);
  var final = next.replace('[ ] 4', '[x] 4');
  at.equal((await run('update_plan', final, 1)).all_tasks_completed, true);
  at.match(panel.innerHTML, /Todos \(4\/4\)/);
  td.renderTodos({ todosPanel: panel }, null);
  var duplicate = await run('update_plan', '- [x] 1 Read a.js\n- [ ] #1 Read b.js', 1);
  at.match(duplicate.message, /Duplicate checklist ID/);
  ctx.approvedRevision = 99;
  at.equal((await run('update_plan', initial, 1)).success, false);
  at.equal(rt.getCurrentPlan(id).rawPlan, final);
  ctx.approvedRevision = undefined;
  await run('create_plan', '- [ ] 1 Check cleanup', 1);
  var replacement = await run('update_plan', '- [x] 1 Check cleanup', 1);
  at.equal(replacement.all_tasks_completed, true);
  at.equal(pp.evaluate(ctx, id).items.length, 1);
  at.equal(pp.evaluate(ctx, id).outstanding, 0);
}

function dynamicWork() {
  var request = '- [ ] 1 Read notes.md\n- [ ] 2 Run a browser test\n- [ ] 3 Write app.js';
  var ctx = { currentUserPrompt: request, updatedPlan: request.replaceAll('[ ]', '[x]') };
  var review = eo.evaluateReview(ctx, { passed: true });
  var report = eo.resolve(ctx, 'dynamic', review, 0, false);
  at.equal(report.outstanding, 0);
  at.equal(report.verification.executed, false);
  at.equal(report.taskStatus, 'completed');
  ml.observe(ctx, 'run_terminal', { command: 'npm test' }, { success: false, exit_code: 1 }, 'failed-test', false, false);
  report = eo.resolve(ctx, 'dynamic', review, 0, false);
  at.equal(report.outstanding, 0);
  at.equal(report.taskStatus, 'verification_failed');
  at.equal(report.items[1].status, 'completed');
  at.equal(report.verified, false);
  ctx.originalItems = [{ explicitId: '1', description: 'Read the old notes' }];
  var progress = pp.evaluate(ctx, 'dynamic');
  at.equal(progress.items.length, 3);
  at.equal(progress.items[0].description, 'Read notes.md');
}

ts.test('explicit updates accept custom workflows and sync the requested marks', executionOrder);
ts.test('checklist wording cannot infer tool requirements or erase a failed check', dynamicWork);
