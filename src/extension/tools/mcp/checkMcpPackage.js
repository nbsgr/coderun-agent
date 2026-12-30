// ==========================================
// CHECK MCP PACKAGE PREFLIGHT TOOL
// ==========================================

import * as mo from '../permissionModes.js';
import * as pi from '../../mcp/mcpPackageInstaller.js';
import * as pm from '../../mcp/pythonMcpManager.js';

// Format a clear preflight report with next-step guidance for the LLM
function formatPreflightMessage(status, sessionId) {
  if (!status.checkable && !status.npmCheckable && !status.packageName) {
    return 'No external package check required for this command (local script or direct executable). You can call add_mcp_server directly.';
  }

  var displayPkg = status.pipPackageName || status.packageName || 'unknown';
  if (status.installed) {
    var lines = [
      'Package "' + displayPkg + '" (' + status.ecosystem + ') is ALREADY installed (' + status.scope + ').',
      'Do NOT install it again — call add_mcp_server directly.'
    ];
    if (Array.isArray(status.consoleScripts) && status.consoleScripts.length > 0) {
      lines.push('Available console script(s): ' + status.consoleScripts.join(', '));
    }
    if (Array.isArray(status.modules) && status.modules.length > 0) {
      lines.push('Top-level Python module(s): ' + status.modules.join(', '));
    }
    return lines.join('\n');
  }

  if (status.publishedOnRegistry === false) {
    return 'Package "' + displayPkg + '" (' + status.ecosystem + ') is NOT installed and was NOT found on the ' +
      (status.ecosystem === 'npm' ? 'npm registry' : 'PyPI') + ' (404).\n' +
      'Do NOT call add_mcp_server or install_mcp_package with "' + displayPkg + '". Check the workspace for a local script or ask the user for the exact package name, file path, or URL.';
  }

  if (mo.fullAccessActive(sessionId)) {
    return 'Package "' + displayPkg + '" is missing. ' + (status.publishedOnRegistry === true
      ? 'Call install_mcp_package using the requested scope or isolated by default, then add_mcp_server.'
      : 'Registry unavailable. Verify package availability before installation.');
  }

  if (status.publishedOnRegistry === true) {
    return 'Package "' + displayPkg + '" (' + status.ecosystem + ') is NOT installed yet, and IS published on ' +
      (status.ecosystem === 'npm' ? 'npm' : 'PyPI') + (status.registrySummary ? (' (' + status.registrySummary + ')') : '') + '.\n' +
      'Next steps:\n' +
      '1. If scope is unspecified, ask via ask_question whether to install "' + displayPkg + '" globally or in CodeRun\'s isolated environment (or cancel).\n' +
      '2. Only after the user chooses a scope, call install_mcp_package.\n' +
      '3. Then call add_mcp_server.';
  }

  return 'Package "' + displayPkg + '" (' + status.ecosystem + ') is NOT installed locally/globally (registry check unavailable/offline).\n' +
    'Ask the user via ask_question whether they want to install "' + displayPkg + '" globally or isolated before calling install_mcp_package.';
}

// Read-only preflight check for whether an MCP package is installed or published on PyPI/npm
export async function* checkMcpPackageTool(args, context) {
  var opts = args || {};
  var workspaceDir = (context && context.workspace) || '';
  var cmd = typeof opts.command === 'string' ? opts.command.trim() : '';
  var cmdArgs = opts.args;
  var rawPkg = typeof opts.package_name === 'string' ? opts.package_name.trim() : '';
  var eco = typeof opts.ecosystem === 'string' ? opts.ecosystem.trim().toLowerCase() : '';

  if (!cmd && !rawPkg) {
    yield {
      type: 'tool_result',
      tool: 'check_mcp_package',
      success: false,
      message: 'Provide either "command" (+ optional "args") or "package_name" (+ "ecosystem").'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'check_mcp_package',
    tool: 'check_mcp_package',
    message: 'Checking MCP package availability: ' + (rawPkg || cmd)
  };

  try {
    var status;
    if (rawPkg) {
      var targetEco = eco === 'npm' ? 'npm' : 'python';
      if (targetEco === 'python') {
        var pyStatus = await pm.checkPythonPackageInstallation(rawPkg, workspaceDir);
        var pyMeta = pyStatus.installed
          ? await pm.inspectPythonPackageEntrypoints(pyStatus.pythonExe, rawPkg)
          : { consoleScripts: [], modules: [] };
        var pyReg = pyStatus.installed
          ? { checked: false, published: true }
          : await pi.checkRegistryAvailability('python', pyStatus.pipPackageName);
        status = {
          checkable: true,
          ecosystem: 'python',
          installed: pyStatus.installed,
          scope: pyStatus.scope,
          packageName: pyStatus.packageName,
          pipPackageName: pyStatus.pipPackageName,
          consoleScripts: pyMeta.consoleScripts,
          modules: pyMeta.modules,
          publishedOnRegistry: pyReg.published,
          registryChecked: pyReg.checked,
          registrySummary: pyReg.summary || ''
        };
      } else {
        var npmStatus = await pi.checkNpmPackageInstallation(rawPkg, workspaceDir);
        var npmReg = npmStatus.installed
          ? { checked: false, published: true }
          : await pi.checkRegistryAvailability('npm', rawPkg);
        status = {
          checkable: true,
          npmCheckable: true,
          ecosystem: 'npm',
          installed: npmStatus.installed,
          scope: npmStatus.scope,
          packageName: npmStatus.packageName,
          publishedOnRegistry: npmReg.published,
          registryChecked: npmReg.checked,
          registrySummary: npmReg.summary || ''
        };
      }
    } else {
      status = await pi.checkMcpPackageStatus(cmd, cmdArgs, workspaceDir, { checkRegistry: true });
    }

    var msg = formatPreflightMessage(status, context?.sessionId);
    yield {
      type: 'tool_result',
      tool: 'check_mcp_package',
      success: true,
      installed: Boolean(status.installed),
      scope: status.scope || null,
      ecosystem: status.ecosystem || null,
      packageName: status.pipPackageName || status.packageName || null,
      moduleName: status.packageName || null,
      publishedOnRegistry: status.publishedOnRegistry !== undefined ? status.publishedOnRegistry : null,
      consoleScripts: status.consoleScripts || [],
      modules: status.modules || [],
      message: msg,
      output: msg
    };
  } catch (err) {
    var errMsg = err ? (err.message || String(err)) : 'Unknown error checking MCP package';
    console.error('[TOOLS:MCP] Failed to check MCP package:', errMsg);
    yield {
      type: 'tool_result',
      tool: 'check_mcp_package',
      success: false,
      message: 'Failed to check MCP package: ' + errMsg
    };
  }
}
