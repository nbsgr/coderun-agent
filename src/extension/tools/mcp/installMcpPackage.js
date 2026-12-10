// ==========================================
// INSTALL MCP PACKAGE AGENT TOOL
// ==========================================

import * as pi from '../../mcp/mcpPackageInstaller.js';

// Validate arguments for install_mcp_package
function validateInstallArgs(args) {
  if (!args || typeof args !== 'object') {
    return { valid: false, error: 'Invalid arguments: expected an object.' };
  }

  var pkgName = typeof args.package_name === 'string' ? args.package_name.trim() : '';
  if (!pi.isValidPackageSpec(pkgName)) {
    return { valid: false, error: 'A valid package_name is required (e.g. "mcp-server-sqlite" or "@modelcontextprotocol/server-github").' };
  }

  var ecosystem = typeof args.ecosystem === 'string' ? args.ecosystem.trim().toLowerCase() : '';
  if (ecosystem !== 'python' && ecosystem !== 'npm') {
    return { valid: false, error: 'Invalid ecosystem "' + ecosystem + '". Expected "python" or "npm".' };
  }

  var scope = typeof args.scope === 'string' ? args.scope.trim().toLowerCase() : '';
  if (scope !== 'global' && scope !== 'isolated') {
    return { valid: false, error: 'Scope is required and must be "global" or "isolated". Ask the user before installing.' };
  }

  return {
    valid: true,
    packageName: pkgName,
    ecosystem: ecosystem,
    scope: scope
  };
}

// Install a missing MCP package into global or isolated environment after user confirmation and permission approval
export async function* installMcpPackageTool(args, context) {
  var parsed = validateInstallArgs(args);
  if (!parsed.valid) {
    yield {
      type: 'tool_result',
      tool: 'install_mcp_package',
      success: false,
      message: parsed.error
    };
    return;
  }

  yield {
    type: 'action',
    action: 'install_mcp_package',
    tool: 'install_mcp_package',
    message: 'Checking & installing ' + parsed.ecosystem + ' package "' + parsed.packageName + '" (' + parsed.scope + ')'
  };

  try {
    var workspaceDir = (context && context.workspace) || '';
    var outcome = await pi.installMcpPackageInScope({
      packageName: parsed.packageName,
      ecosystem: parsed.ecosystem,
      scope: parsed.scope,
      workspaceDir: workspaceDir
    });

    if (outcome.alreadyInstalled) {
      var alreadyScripts = Array.isArray(outcome.consoleScripts) ? outcome.consoleScripts : [];
      var alreadyMods = Array.isArray(outcome.modules) ? outcome.modules : [];
      var alreadyNote = 'Package "' + outcome.packageName + '" is already installed (' + outcome.scope + '). Skipped installation — you can now call add_mcp_server.';
      if (alreadyScripts.length > 0) {
        alreadyNote += '\nConsole script(s): ' + alreadyScripts.join(', ') + ' (prefer command: "' + alreadyScripts[0] + '", args: []).';
      }
      if (alreadyMods.length > 0) {
        alreadyNote += '\nPython module(s): ' + alreadyMods.join(', ');
      }
      yield {
        type: 'tool_result',
        tool: 'install_mcp_package',
        success: true,
        alreadyInstalled: true,
        installed: false,
        ecosystem: outcome.ecosystem,
        scope: outcome.scope,
        packageName: outcome.packageName,
        consoleScripts: alreadyScripts,
        modules: alreadyMods,
        message: alreadyNote
      };
      return;
    }

    var scripts = Array.isArray(outcome.consoleScripts) ? outcome.consoleScripts : [];
    var modules = Array.isArray(outcome.modules) ? outcome.modules : [];
    var successNote = 'Successfully installed ' + outcome.ecosystem + ' package "' + outcome.packageName + '" (' + outcome.scope + '). You can now call add_mcp_server.';
    if (scripts.length > 0) {
      successNote += '\nDiscovered console script(s): ' + scripts.join(', ') + ' (prefer command: "' + scripts[0] + '", args: []).';
    }
    if (modules.length > 0) {
      successNote += '\nTop-level Python module(s): ' + modules.join(', ');
    }

    yield {
      type: 'tool_result',
      tool: 'install_mcp_package',
      success: true,
      alreadyInstalled: false,
      installed: true,
      ecosystem: outcome.ecosystem,
      scope: outcome.scope,
      packageName: outcome.packageName,
      consoleScripts: scripts,
      modules: modules,
      message: successNote
    };
  } catch (err) {
    var errMsg = err ? (err.message || String(err)) : 'Unknown package installation error';
    console.error('[TOOLS:MCP] Package install failed:', errMsg);
    yield {
      type: 'tool_result',
      tool: 'install_mcp_package',
      success: false,
      installed: false,
      ecosystem: parsed.ecosystem,
      scope: parsed.scope,
      packageName: parsed.packageName,
      message: errMsg
    };
  }
}
