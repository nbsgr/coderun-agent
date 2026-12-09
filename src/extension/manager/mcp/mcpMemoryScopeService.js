// ==========================================
// MCP MEMORY SERVER SCOPING SERVICE
// ==========================================

import * as crypto from 'crypto';
import * as path from 'path';
import * as mr from '../../repository/mcp/mcpConfigRepo.js';
import * as wc from '../../context/workspace/workspaceContext.js';

// Compute deterministic per-workspace MEMORY_FILE_PATH inside ~/.coderun/mcp-memory/
function resolveScopedMemoryFilePath(workspaceFolder) {
  var paths = mr.getMcpConfigPaths();
  var baseDir = path.join(paths.configDir, 'mcp-memory');
  var ws = workspaceFolder || wc.getWorkspaceFolder() || 'default';
  var normalizedWs = String(ws).replace(/\\/g, '/').toLowerCase();
  var wsHash = normalizedWs === 'default'
    ? 'default'
    : crypto.createHash('sha1').update(normalizedWs, 'utf8').digest('hex').slice(0, 12);
  return path.join(baseDir, 'memory_' + wsHash + '.json');
}

// Attach scoped MEMORY_FILE_PATH to built-in memory server environment when not user-overridden
export function applyMemoryServerIsolationEnv(clientConfig, serverId, workspaceFolder) {
  if (!clientConfig || serverId !== 'memory') {
    return clientConfig;
  }
  clientConfig.env = Object.assign({}, clientConfig.env || {});
  if (!clientConfig.env.MEMORY_FILE_PATH) {
    clientConfig.env.MEMORY_FILE_PATH = resolveScopedMemoryFilePath(workspaceFolder);
  }
  return clientConfig;
}
