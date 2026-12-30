// ==========================================
// CONVERSATIONAL HOOK TOOLS
// ==========================================
import * as hm from '../../manager/hooks/hookManager.js';
import * as hv from '../../manager/hooks/hookValidator.js';

function handler(name) {
  async function* run(args, ctx) {
    try {
      var result = await hm.manage(name, args, ctx);
      yield { type: 'tool_result', tool: name, success: result?.status ? result.status === 'passed' : true, content: JSON.stringify(result) };
    } catch (error) {
      yield { type: 'tool_result', tool: name, success: false, denied: true, message: error.message };
    }
  }
  return run;
}

export function descriptors() {
  var list = { type: 'array', items: { type: 'string' } };
  var id = { type: 'string', description: 'Exact ID from list_hooks' };
  var fields = { name: { type: 'string' }, event: { type: 'string', enum: hv.events },
    command: { type: 'string', description: 'Executable only. Use args for flags and variables.' },
    args: list, include: list, exclude: list, enabled: { type: 'boolean' }, timeoutMs: { type: 'integer' },
    onFailure: { type: 'string', enum: hv.policies }, scope: { type: 'string', enum: ['workspace'] } };
  var definitions = [
    ['list_hook_events', 'Discover hook events, variables, and failure policies.', {}],
    ['list_hooks', 'List workspace automation, IDs, triggers and approval state.', {}],
    ['get_hook_logs', 'Inspect recent workspace hook results and bounded diagnostic output.', { hookId: id, status: { type: 'string' }, limit: { type: 'integer' } }],
    ['create_hook', 'Propose a project hook on user request. Use args like ["format", "${file}"] and include globs. Requires user approval.', fields, ['name', 'event', 'command']],
    ['update_hook', 'Propose changes to a project hook for review.', { hookId: id, changes: { type: 'object', properties: fields } }, ['hookId', 'changes']],
    ['delete_hook', 'Remove a workspace hook after review.', { hookId: id }, ['hookId']],
    ['enable_hook', 'Request approval to enable a workspace hook.', { hookId: id }, ['hookId']],
    ['disable_hook', 'Disable a hook persistently or just for the current task.', { hookId: id, duration: { type: 'string', enum: ['persistent', 'current_task'] } }, ['hookId']],
    ['test_hook', 'Preview a resolved command. Set dryRun false to request a one-time execution.', { hookId: id, file: { type: 'string' }, dryRun: { type: 'boolean' } }, ['hookId']]
  ];
  var tools = [];
  for (var [name, description, parameters, required] of definitions) {
    var inspect = hm.inspection.includes(name);
    tools.push({ name, description, parameters, required: required || [], category: 'hooks', handler: handler(name),
      readOnly: inspect, rootOnly: !inspect, dangerous: !inspect, timeout: 660000 });
  }
  return tools;
}
