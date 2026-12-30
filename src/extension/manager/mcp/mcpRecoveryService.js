// ==========================================
// MCP CRASH RECOVERY & RETRY CALL HELPER
// ==========================================

import * as mc from './mcpConfigService.js';

// Detect transport or dead-process errors eligible for one automatic MCP reconnect attempt
function isRecoverableMcpError(err) {
  var msg = (err && err.message) ? String(err.message).toLowerCase() : String(err || '').toLowerCase();
  if (!msg) return false;
  return (
    msg.indexOf('not running') !== -1 ||
    msg.indexOf('stdin is closed') !== -1 ||
    msg.indexOf('was stopped') !== -1 ||
    msg.indexOf('stream error') !== -1 ||
    msg.indexOf('econnreset') !== -1 ||
    msg.indexOf('econnrefused') !== -1 ||
    msg.indexOf('epipe') !== -1 ||
    msg.indexOf('socket hang up') !== -1
  );
}

// Attempt a single mutex-guarded MCP server restart and return the fresh active client
async function tryReconnectClient(serverId, isCurrent) {
  if (!isCurrent()) return null;
  var state = mc.getMcpRuntimeState();
  var reconnectFn = state.reconnectServerFn;
  if (typeof reconnectFn !== 'function') {
    return null;
  }
  var cfg = await mc.loadConfig();
  var serverCfg = cfg && cfg.servers ? cfg.servers[serverId] : null;
  if (!isCurrent() || !serverCfg || serverCfg.enabled === false) {
    return null;
  }
  var restartResult = await reconnectFn(serverCfg);
  if (!isCurrent() || !restartResult || !restartResult.success) {
    return null;
  }
  return state.activeClients[serverId] || null;
}

// Call an MCP tool and automatically recover once if the backing server crashed mid-session
export async function callMcpToolWithRecovery(client, serverId, rawToolName, args, policy) {
  var state = mc.getMcpRuntimeState();
  var generation = state.generation;
  var version = state.serverGenerations.get(serverId);
  function isCurrent() {
    return !policy?.signal?.aborted && !policy?.signal?.stopped && generation === state.generation && version === state.serverGenerations.get(serverId);
  }
  var activeClient = client;
  var needsInitialReconnect = !activeClient ||
    (typeof activeClient.getStatus === 'function' && !activeClient.getStatus().connected);

  if (needsInitialReconnect) {
    var revived = await tryReconnectClient(serverId, isCurrent);
    if (!isCurrent()) throw new Error('[MCP] Reconnect cancelled');
    if (revived) {
      activeClient = revived;
    }
  }

  if (!isCurrent() || !activeClient) throw new Error('[MCP] Tool unavailable before dispatch');
  try {
    return await activeClient.callTool(rawToolName, args);
  } catch (firstErr) {
    if (!isCurrent()) {
      if (!policy?.safeRead && firstErr instanceof Error) firstErr.unknownOutcome = true;
      throw firstErr;
    }
    // Transport loss after dispatch cannot prove that a mutation failed.
    if (policy?.safeRead !== true) {
      var uncertain = new Error('MCP outcome unknown after dispatch. Inspect external state before retrying ' + rawToolName + '.');
      uncertain.unknownOutcome = true;
      throw uncertain;
    }
    if (!isRecoverableMcpError(firstErr)) throw firstErr;
    var recovered = await tryReconnectClient(serverId, isCurrent);
    if (!recovered || !isCurrent()) {
      throw firstErr;
    }
    return await recovered.callTool(rawToolName, args);
  }
}
