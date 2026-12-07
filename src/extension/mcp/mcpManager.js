// mcpManager.js (compatibility barrel — re-exports from manager/mcp/ and manager/browser/)
export {
  loadConfig,
  saveConfig
} from '../manager/mcp/mcpConfigService.js';

export {
  registerServerTools,
  getMcpPromptContext
} from '../manager/mcp/mcpToolsRegistry.js';

export {
  startServer,
  stopServer,
  addServer,
  removeServer,
  toggleServer,
  toggleServerTool,
  refreshServer,
  toggleBuiltinTool,
  toggleAllBuiltinTools,
  getBuiltinAgentTools,
  getServersSummary,
  initMcpManager,
  stopAllServers
} from '../manager/mcp/mcpConnectionService.js';

export {
  detectSystemBrowser,
  buildBrowserInstallCommand,
  ensureLocalBrowserInstalled
} from '../manager/browser/browserInstaller.js';
