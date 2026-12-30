// ==========================================
// USER-INITIATED WORKSPACE AUTOMATION
// ==========================================
import * as vs from 'vscode';
import * as wc from '../../context/workspace/workspaceContext.js';
import * as hm from '../../manager/hooks/hookManager.js';
import * as wm from '../../manager/agent/workModes.js';
import * as pm from '../../tools/permissionModes.js';
import * as tr from '../../tools/toolRegistry.js';
import * as io from '../../repository/hooks/hookTransfer.js';

function researchTools() {
  var result = [];
  for (var definition of tr.getDefinitions()) {
    var name = definition.function.name;
    var metadata = tr.get(name)?.metadata;
    if (metadata?.category === 'mcp' && metadata.researchEligible && name.startsWith('mcp__')) {
      result.push({ name, enabled: wm.researchEnabled(name, metadata) });
    }
  }
  return result;
}

async function research(args) {
  var binding = tr.get(args.name);
  if (!args.enable) return wm.setResearch(args.name, null);
  if (!vs.workspace.isTrusted || !binding?.metadata?.researchEligible || binding.metadata.category !== 'mcp') throw new Error('Select a connected read-only MCP tool.');
  var approved = await vs.window.showWarningMessage('Allow this external tool in Plan until it reconnects?', {
    modal: true, detail: args.name + '\n' + binding.description + '\nOnly allow trusted research tools. Read-only hints are supplied by the server.'
  }, 'Allow research');
  if (approved === 'Allow research' && binding === tr.get(args.name)) wm.setResearch(args.name, binding.metadata);
}

export async function handle(request) {
  var { action, args, conversationId } = request.message;
  var ctx = { workspace: wc.getWorkspaceFolder(), sessionId: conversationId || 'dashboard', agentType: 'root' };
  var response = { type: 'hookDashboardState' };
  try {
    if (action && action !== 'refresh') {
      if (pm.isModeLocked(ctx.sessionId) || wm.planning(ctx.sessionId)) throw new Error('Switch to idle Act mode to manage hooks.');
      if (action === 'research') await research(args);
      else if (action === 'export' || action === 'import') await io.transfer(action, ctx.workspace);
      else response.result = await hm.manage(action, args || {}, ctx);
    }
  } catch (error) {
    response.error = error.message;
  }
  try {
    response.workspace = ctx.workspace;
    response.research = researchTools();
    response.events = await hm.manage('list_hook_events', {}, ctx);
    response.hooks = await hm.manage('list_hooks', {}, ctx);
    response.logs = await hm.manage('get_hook_logs', { limit: 50 }, ctx);
  } catch (error) {
    response.error = response.error || error.message;
  }
  await request.webview.postMessage(response);
}
