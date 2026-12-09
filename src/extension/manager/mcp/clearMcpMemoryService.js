// ==========================================
// CLEAR SCOPED MCP MEMORY GRAPH SERVICE
// ==========================================

import * as mm from '../../repository/mcp/mcpMemoryRepo.js';
import * as ms from './mcpMemoryScopeService.js';
import * as mc from './mcpConfigService.js';
import * as mn from './mcpConnectionService.js';

// Wipe scoped MCP memory graph file for current workspace and restart memory server if running
export async function clearMcpMemory(workspaceFolder) {
  var cfg = await mc.loadConfig();
  var memServer = cfg && cfg.servers ? Object.assign({}, cfg.servers.memory || {}) : { id: 'memory' };
  ms.applyMemoryServerIsolationEnv(memServer, 'memory', workspaceFolder);
  var targetFile = memServer && memServer.env ? memServer.env.MEMORY_FILE_PATH : '';
  var resetOutcome = await mm.resetMemoryStorageFile(targetFile);
  if (!resetOutcome.success) {
    return resetOutcome;
  }

  var state = mc.getMcpRuntimeState();
  if (state && state.activeClients && state.activeClients.memory) {
    try {
      await mn.refreshServer('memory');
    } catch (refErr) {
      console.warn('[MCP MEMORY] Restart after memory clear failed:', refErr ? refErr.message : refErr);
    }
  }
  return { success: true, filePath: targetFile };
}
