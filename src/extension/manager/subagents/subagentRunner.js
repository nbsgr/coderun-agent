// subagentRunner.js
// Spawns isolated child subagents, resolves model overrides, runs their agentLoop, and awaits completion.
// Pure functions, traditional function declarations only.

import * as modes from '../../tools/permissionModes.js';
import * as attachmentPolicy from '../../providers/attachmentPolicy.js';
import * as as from '../../agents/state/agentState.js';
import * as rt from '../../agents/state/runtime.js';
import * as mm from '../../context/session/memoryManager.js';
import * as st from '../../agents/subagents/subagentTypes.js';
import { buildSubagentMessages } from '../../agents/prompt/promptBuilder.js';
import * as tm from '../../tools/terminalManager.js';
import * as pm from '../../tools/permissions.js';
import * as cf from '../../agents/config/config.js';
import * as sr from './subagentRegistry.js';
import * as er from './subagentEventRouter.js';
import * as cj from './startChildJournal.js';
import * as fn from './settleSubagent.js';
import * as lc from './subagentLifecycleControl.js';

// ==========================================
// SUBAGENT SPAWNING & EXECUTION
// ==========================================

export function spawnSubagent(options, parentContext) {
  var opt = options || {};
  var parentCtx = parentContext || {};
  var parentSignal = parentCtx.signal?.signal || parentCtx.signal;
  if (parentCtx.signal?.stopped || parentSignal?.aborted) throw new Error('Parent session stopped before delegation.');
  var parentSessionId = opt.parentSessionId || parentCtx.sessionId || 'default';
  var role = opt.role || 'coder';
  var agentId = opt.agentId || opt.id || opt.subagent_id || ('subagent_' + role + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
  var name = opt.name || role || agentId;
  var task = opt.task || '';
  var limits = st.normalizeLimits(opt.limits || parentCtx.subagentLimits || sr.getLimits());

  var parentRuntime = rt.getSessionRuntime(parentSessionId);
  if (parentRuntime && parentRuntime.depth >= limits.maxDepth) {
    throw new Error('Subagent delegation depth limit reached (' + limits.maxDepth + ').');
  }

  var state = sr.getRegistryState();
  var subKey = parentSessionId + ':' + agentId;
  var previous = state.subagents[subKey];
  if (previous && (!previous.result || (previous.durable && !previous.committed && !previous.persistenceFailed))) {
    throw new Error("Subagent with id '" + agentId + "' is already running or active in this session.");
  }

  var activeList = sr.listSubagents(parentSessionId);
  var assignments = parentCtx.executionBudget?.assignments;
  var assignment = JSON.stringify([parentSessionId, task.trim().replace(/\s+/g, ' '), opt.context || '', role]);
  if (assignments?.size >= parentCtx.executionBudget?.childLimit) throw new Error('Resource preset child limit reached. Wait for an active child.');
  if (assignments?.has(assignment)) throw new Error('An identical assignment is already active. Wait for its result.');
  var activeCount = 0;
  for (var a = 0; a < activeList.length; a++) {
    if (['running', 'paused', 'pausing', 'waiting', 'starting'].includes(activeList[a].status)) activeCount++;
  }
  if (activeCount >= limits.maxConcurrent) {
    throw new Error('Maximum concurrent subagents limit reached (' + limits.maxConcurrent + ').');
  }

  var identity = st.createSubagentIdentity({
    id: opt.id || agentId,
    name: name,
    task: task,
    role: role,
    context: opt.context || '',
    execution: opt.execution || 'async',
    parentAgentId: parentRuntime ? parentRuntime.agentId : (parentCtx.agentId || null),
    parentSessionId: parentSessionId,
    rootSessionId: parentCtx.rootSessionId || parentSessionId,
    agentId: agentId,
    depth: parentRuntime ? parentRuntime.depth : 0,
    maxDepth: limits.maxDepth
  });
  var subagentSessionId = identity.sessionId;

  rt.initAgentIdentity(identity, subagentSessionId);
  as.reset(subagentSessionId);
  as.transition('thinking', subagentSessionId);
  mm.setCurrentGoal(identity.task, subagentSessionId);

  var pauseSignal = { paused: false, resumePromise: null, resumeResolve: null };
  var abortController = new AbortController();
  abortController.stopped = false;
  var record = null;
  function getRecordRef() {
    return record;
  }
  var subagentSendEvent = er.createSubagentEventForwarder(identity, parentSessionId, subagentSessionId, getRecordRef, parentCtx);

  var defaults = sr.getSubagentDefaults();
  record = {
    agentId: agentId,
    role: role,
    status: 'running',
    identity: identity,
    sessionId: subagentSessionId,
    parentSessionId: parentSessionId,
    abortController: abortController,
    pauseSignal: pauseSignal,
    promise: null,
    result: null,
    journal: parentCtx.journal,
    persistRecord: sr.persistRecord,
    error: null,
    toolsExecuted: 0,
    sendEvent: subagentSendEvent,
    safePaused: false,
    startedAt: Date.now(),
    completedAt: 0,
    config: opt.config || parentCtx.config || {},
    args: opt,
    limits: limits
  };
  var initialSubProv = (opt && opt.provider) || (defaults && defaults.provider) || (record.config && record.config.provider) || '';
  var initialSubModel = (opt && opt.model) || (defaults && defaults.model) || (record.config && record.config.model) || '';
  record.provider = initialSubProv;
  record.model = initialSubModel;

  if (state.subagents[subKey]) state.subagents[subKey].detached = true;
  state.subagents[subKey] = record;
  sr.persistRecord(record);
  if (!state.subagentsByParent[parentSessionId]) state.subagentsByParent[parentSessionId] = [];
  if (state.subagentsByParent[parentSessionId].indexOf(agentId) === -1) state.subagentsByParent[parentSessionId].push(agentId);

  var storage = parentCtx.journal?.context || sr.getStorageContext();
  if (storage?.globalStorageUri) record.opening = cj.startChildJournal(record, storage);
  subagentSendEvent({
    type: 'subagent_spawned',
    sessionId: parentSessionId,
    parentSessionId: parentSessionId,
    subagentSessionId: subagentSessionId,
    subagent_id: identity.id,
    id: identity.id,
    agentId: agentId,
    name: identity.name,
    role: identity.role,
    task: identity.task,
    execution: identity.execution,
    status: 'running',
    subagent: {
      id: identity.id,
      agentId: agentId,
      name: identity.name,
      role: identity.role,
      task: identity.task,
      execution: identity.execution,
      status: 'running',
      provider: initialSubProv,
      model: initialSubModel
    }
  });

  async function runSubagentTask() {
    var runner = (parentCtx && parentCtx.agentRunner) || sr.getAgentRunner();
    var loopResult;
    var failure;
    try {
      if (record.opening) await record.opening;
      if (record.result) return record.result;
      if (!runner) throw new Error('Subagent agent runner is not available.');
      tm.setSendEventCallback(subagentSendEvent, subagentSessionId);
      if (limits.timeoutMs > 0) {
        record.timeoutTimer = setTimeout(function onSubagentTimeout() {
          if (!record.detached && !record.result && !as.isTerminal(record.sessionId)) {
            lc.stopSubagent(agentId, parentSessionId, 'Subagent execution timeout');
          }
        }, limits.timeoutMs);
      }
      var initialMessages = await buildSubagentMessages(
        identity.task,
        identity.context,
        parentCtx.workspace || '',
        identity
      );

      if (record.result) return record.result;
      function subagentAskPermission(toolName, args, tcId, sendEv, sId) {
        var sid = sId || subagentSessionId;
        var subDecision = pm.getRequestDecision(toolName, args, sid, parentSessionId);
        if (subDecision) return Promise.resolve(subDecision === 'allow');
        if (typeof parentCtx.askPermission === 'function') {
          return parentCtx.askPermission(toolName, args, tcId, sendEv, sid, parentSessionId);
        }
        // Without a host prompt handler there is nobody to answer the request.
        return Promise.resolve(false);
      }

      var childConfig = Object.assign({}, record.config, { maxIterations: limits.maxIterations });
      var targetProvider = (opt && opt.provider) || (defaults && defaults.provider) || '';
      var targetModel = (opt && opt.model) || (defaults && defaults.model) || '';

      if (targetProvider) {
        if (!targetModel) childConfig.model = '';
        try {
          var provCfg = await cf.getProviderConfigByName(sr.getStorageContext(), targetProvider);
          if (provCfg) {
            childConfig.provider = provCfg.provider;
            childConfig.baseUrl = provCfg.baseUrl;
            childConfig.apiKey = provCfg.apiKey;
            childConfig.apiType = provCfg.apiType;
            childConfig.reasoningEffort = provCfg.reasoningEffort || '';
            if (provCfg.needsKey !== undefined) childConfig.needsKey = provCfg.needsKey;
            if (provCfg.model && !targetModel) targetModel = provCfg.model;
          } else {
            throw new Error('Missing provider configuration for ' + targetProvider);
          }
        } catch (provErr) {
          console.error('[SUBAGENT MGR] Failed to resolve subagent provider config:', provErr);
          throw provErr;
        }
      }
      if (record.result) return record.result;
      if (targetModel) childConfig.model = targetModel;
      if (childConfig.provider !== parentCtx.config?.provider || childConfig.model !== parentCtx.config?.model ||
          childConfig.baseUrl !== parentCtx.config?.baseUrl || childConfig.apiType !== parentCtx.config?.apiType) {
        delete childConfig.contextLength;
        delete childConfig.ollamaNumCtx;
        childConfig.inputOverrides = cf.getConfig().inputCapabilities?.[childConfig.provider + '/' + childConfig.model];
      }
      record.provider = childConfig.provider;
      record.model = childConfig.model;
      sr.persistRecord(record);

      if (record.opening) {
        record.journal.record('child_input', { sessionId: subagentSessionId, messages: initialMessages,
          model: childConfig.model, provider: childConfig.provider });
        await record.journal.flush();
      } else if (parentCtx.journal) {
        parentCtx.journal.record('child_prompt', { sessionId: subagentSessionId, parentSessionId, task: identity.task, model: childConfig.model, provider: childConfig.provider });
        await parentCtx.journal.flush();
      }
      // A stop or timeout during setup must never dispatch the child.
      while (pauseSignal.paused) await pauseSignal.resumePromise;
      if (record.result) return record.result;
      var share = attachmentPolicy.allowChild(parentCtx.config, childConfig, parentCtx.shareAttachments);
      loopResult = await runner(identity.task, childConfig, {
        journal: record.journal,
        workspace: parentCtx.workspace || '',
        history: initialMessages,
        sendEvent: subagentSendEvent,
        askPermission: subagentAskPermission,
        signal: abortController,
        pauseSignal: pauseSignal,
        agentIdentity: identity,
        rootSessionId: identity.rootSessionId,
        executionBudget: parentCtx.executionBudget,
        extensionContext: parentCtx.extensionContext,
        agentRunner: runner,
        images: share ? parentCtx.images || [] : [],
        attachments: share ? parentCtx.attachments || [] : [],
        sessionId: subagentSessionId,
        isContinuation: false
      });
    } catch (error) {
      failure = error;
    }
    // Notification or storage failures must never turn a settled success into another outcome.
    if (!failure && !parentSignal?.aborted) parentCtx.acceptDelivery?.(subagentSessionId, loopResult?.completionEvidence, identity.execution);
    return fn.settleSubagent(record, loopResult, failure);
  }

  function registerStopResolver(resolve) {
    record.resolveStop = resolve;
  }
  // Wake existing waiters even if an external runner ignores its abort signal.
  var stopped = new Promise(registerStopResolver);
  function stopWithParent() {
    if (!record.detached && !record.result && !as.isTerminal(record.sessionId)) {
      lc.stopSubagent(record.sessionId, parentSessionId, 'Parent session stopped');
    }
  }
  if (parentSignal?.aborted) stopWithParent();
  else parentSignal?.addEventListener?.('abort', stopWithParent, { once: true });

  async function waitForCommit(result) {
    parentSignal?.removeEventListener?.('abort', stopWithParent);
    await record.durable;
    return result;
  }
  var releaseMode = modes.reserveMode(parentSessionId, null, subagentSessionId);
  function releaseAssignment() {
    assignments?.delete(assignment);
    releaseMode?.();
  }
  assignments?.add(assignment);
  record.promise = Promise.race([runSubagentTask(), stopped]).then(waitForCommit).finally(releaseAssignment);
  function reportChildError(error) {
    record.persistenceFailed = true;
    console.error('[SUBAGENT] Child could not be committed:', error.message);
  }
  record.promise.catch(reportChildError);
  return record;
}


export async function waitForSubagent(subagentId, parentSessionId) {
  var rec = sr.getSubagent(subagentId, parentSessionId);
  if (!rec) throw new Error("Subagent '" + subagentId + "' not found.");
  if (rec.promise) return await rec.promise;
  if (rec.result) return rec.result;
  return null;
}
