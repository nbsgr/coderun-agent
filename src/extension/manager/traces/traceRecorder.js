// traceRecorder.js
// Records live agent run lifecycle, transitions, LLM steps, tool calls, final responses, and metrics.
// Pure functions, traditional function declarations only.

import * as ts from './traceStore.js';
import * as tr from './traceRedactor.js';

// ==========================================
// TRACE EVENT & STEP RECORDER
// ==========================================

function createNewRun(sessionId, runId, userQuery, contextData, model, provider, agentIdentity) {
  var now = Date.now();
  var aId = (agentIdentity && agentIdentity.agentId) || (contextData && contextData.agentId) || 'root';
  var aName = (agentIdentity && agentIdentity.name) || (contextData && contextData.name) || '';
  var aTask = (agentIdentity && agentIdentity.task) || (contextData && contextData.task) || userQuery || '';
  var pAgentId = (agentIdentity && agentIdentity.parentAgentId) || (contextData && contextData.parentAgentId) || null;
  var pSessionId = (agentIdentity && agentIdentity.parentSessionId) || (contextData && contextData.parentSessionId) || null;
  var depth = 0;
  if (agentIdentity && agentIdentity.depth !== undefined) depth = agentIdentity.depth;
  else if (contextData && contextData.depth !== undefined) depth = contextData.depth;
  var role = (agentIdentity && agentIdentity.role) || (contextData && contextData.role) || 'coder';
  var aType = (agentIdentity && agentIdentity.agentType) || (contextData && contextData.agentType) || 'root';

  return {
    id: runId || 'run_' + now + '_' + Math.random().toString(36).substring(2, 8),
    sessionId: sessionId || 'session_' + now,
    agentId: aId,
    name: aName,
    task: aTask,
    parentAgentId: pAgentId,
    parentSessionId: pSessionId,
    depth: depth,
    role: role,
    agentType: aType,
    startedAt: now,
    completedAt: 0,
    durationMs: 0,
    status: 'running',
    provider: provider || 'ollama',
    model: model || '',
    user: {
      query: userQuery || '',
      images: (contextData && contextData.images) || [],
      context: {
        workspaceFolder: (contextData && contextData.workspaceFolder) || '',
        openFiles: (contextData && contextData.openFiles) || [],
        systemPromptTokens: (contextData && contextData.systemPromptTokens) || 0
      }
    },
    steps: [],
    finalResponse: { text: '', thinking: '', durationMs: 0 },
    metrics: {
      totalDurationMs: 0,
      totalTokens: { input: 0, output: 0, total: 0 },
      toolsExecuted: 0,
      filesTouched: []
    },
    transitions: [],
    events: [],
    observations: [],
    decisions: []
  };
}

function findOrCreateStep(trace, stepIndex) {
  var index = stepIndex || (trace.steps.length + 1);
  for (var i = 0; i < trace.steps.length; i++) {
    if (trace.steps[i].stepIndex === index) return trace.steps[i];
  }
  var newStep = {
    stepIndex: index,
    llmCall: {
      model: trace.model,
      provider: trace.provider,
      messages: { system: '', user: '', toolResults: null },
      thinking: '',
      decision: '',
      tokens: { input: 0, output: 0, total: 0 },
      durationMs: 0
    },
    toolCalls: []
  };
  trace.steps.push(newStep);
  return newStep;
}

export function startRun(sessionId, runId, userQuery, contextData, model, provider, isContinuation, agentIdentity) {
  if (!sessionId) sessionId = 'session_' + Date.now();
  var refs = ts.getStateRefs();
  if (!refs.completedTracesBySession[sessionId]) refs.completedTracesBySession[sessionId] = [];

  if (refs.activeTracesBySession[sessionId] && (isContinuation || !userQuery || userQuery === 'Continue')) {
    var existingActive = refs.activeTracesBySession[sessionId];
    existingActive.status = 'running';
    existingActive.completedAt = 0;
    return existingActive;
  }

  if (refs.activeTracesBySession[sessionId]) {
    var prev = refs.activeTracesBySession[sessionId];
    if (prev.status === 'running') {
      prev.status = prev.error ? 'failed' : 'completed';
      prev.completedAt = Date.now();
      prev.durationMs = prev.completedAt - prev.startedAt;
      prev.asciiTree = tr.generateAsciiTree(prev);
      var alreadyIn = false;
      for (var p = 0; p < refs.completedTracesBySession[sessionId].length; p++) {
        if (refs.completedTracesBySession[sessionId][p].id === prev.id) {
          alreadyIn = true;
          refs.completedTracesBySession[sessionId][p] = prev;
          break;
        }
      }
      if (!alreadyIn) refs.completedTracesBySession[sessionId].push(prev);
    }
  }

  var identity = agentIdentity || (contextData && contextData.agentIdentity) || contextData;
  var run = createNewRun(sessionId, runId, userQuery, contextData, model, provider, identity);
  refs.activeTracesBySession[sessionId] = run;
  return run;
}

export function startTrace(sessionId, goal) {
  return startRun(sessionId, null, goal, {}, '', '');
}

export function recordTransition(sessionId, from, to) {
  var trace = ts.getActiveTrace(sessionId);
  if (trace) trace.transitions.push({ from: from, to: to, ts: Date.now() });
}

export function recordEvent(sessionId, event, data) {
  var trace = ts.getActiveTrace(sessionId);
  if (trace) trace.events.push({ event: event, data: data, ts: Date.now() });
}

export function recordDecision(sessionId, tool, decision, reason) {
  var trace = ts.getActiveTrace(sessionId);
  if (trace) trace.decisions.push({ tool: tool, decision: decision, reason: reason || '', ts: Date.now() });
}

export function recordObservation(sessionId, observation) {
  var trace = ts.getActiveTrace(sessionId);
  if (trace) trace.observations.push(observation);
}

export function recordLLMCall(sessionId, stepIndex, llmData) {
  var trace = ts.getActiveTrace(sessionId);
  if (!trace) return null;
  var step = findOrCreateStep(trace, stepIndex);
  var inputTokens = (llmData && llmData.tokens && llmData.tokens.input) || 0;
  var outputTokens = (llmData && llmData.tokens && llmData.tokens.output) || 0;
  step.llmCall = {
    model: (llmData && llmData.model) || trace.model,
    provider: (llmData && llmData.provider) || trace.provider,
    messages: {
      system: (llmData && llmData.messages && llmData.messages.system) || '',
      user: (llmData && llmData.messages && llmData.messages.user) || trace.user.query,
      toolResults: (llmData && llmData.messages && llmData.messages.toolResults) || null
    },
    content: llmData?.content || '',
    thinking: (llmData && llmData.thinking) || '',
    decision: (llmData && llmData.decision) || '',
    tokens: { input: inputTokens, output: outputTokens, total: inputTokens + outputTokens },
    durationMs: (llmData && llmData.durationMs) || 0
  };
  trace.metrics.totalTokens.input += inputTokens;
  trace.metrics.totalTokens.output += outputTokens;
  trace.metrics.totalTokens.total = trace.metrics.totalTokens.input + trace.metrics.totalTokens.output;
  return trace;
}

export function recordToolCall(sessionId, stepIndex, toolData) {
  var trace = ts.getActiveTrace(sessionId);
  if (!trace) return null;
  var step = findOrCreateStep(trace, stepIndex);
  var toolRecord = {
    id: (toolData && toolData.id) || 'tool_' + Date.now(),
    toolName: (toolData && toolData.toolName) || '',
    command: (toolData && toolData.command) || '',
    input: (toolData && toolData.input) || {},
    output: toolData?.output ?? '',
    rawResult: toolData?.rawResult,
    outcomeStatus: toolData?.outcomeStatus,
    success: toolData && toolData.success !== false,
    durationMs: (toolData && toolData.durationMs) || 0,
    checkpointId: (toolData && (toolData.checkpointId || toolData.checkpoint_id)) || null,
    filePath: (toolData && toolData.filePath) || '',
    timestamp: Date.now()
  };

  var existingIdx = -1;
  for (var i = 0; i < step.toolCalls.length; i++) {
    if (step.toolCalls[i].id === toolRecord.id) {
      existingIdx = i;
      break;
    }
  }
  if (existingIdx >= 0) {
    step.toolCalls[existingIdx] = toolRecord;
  } else {
    step.toolCalls.push(toolRecord);
    trace.metrics.toolsExecuted += 1;
  }

  var targetFile = (toolData && toolData.input && (toolData.input.file_path || toolData.input.folder_path)) || '';
  if (targetFile && trace.metrics.filesTouched.indexOf(targetFile) === -1) {
    trace.metrics.filesTouched.push(targetFile);
  }
  return trace;
}

export function recordFinalResponse(sessionId, responseData) {
  var trace = ts.getActiveTrace(sessionId);
  if (!trace) return null;
  trace.finalResponse = {
    text: (responseData && responseData.text) || '',
    thinking: (responseData && responseData.thinking) || '',
    durationMs: (responseData && responseData.durationMs) || 0
  };
  return trace;
}

export function finishRun(sessionId, status, metrics) {
  var trace = ts.getActiveTrace(sessionId);
  if (!trace) return null;

  var terminalStatuses = { completed: true, failed: true, cancelled: true, stopped: true, max_iterations: true };
  if (trace.completedAt && terminalStatuses[trace.status]) return trace;

  var now = Date.now();
  trace.status = status || 'completed';
  trace.completedAt = now;
  trace.durationMs = now - trace.startedAt;
  trace.metrics.totalDurationMs = trace.durationMs;

  if (metrics) {
    if (metrics.totalTokens) {
      var inT = metrics.totalTokens.input !== undefined ? metrics.totalTokens.input : (metrics.totalTokens.prompt_tokens || 0);
      var outT = metrics.totalTokens.output !== undefined ? metrics.totalTokens.output : (metrics.totalTokens.completion_tokens || 0);
      var totT = metrics.totalTokens.total !== undefined ? metrics.totalTokens.total : (inT + outT);
      if (totT > 0 || inT > 0 || outT > 0 || !trace.metrics.totalTokens || trace.metrics.totalTokens.total === 0) {
        trace.metrics.totalTokens = { input: inT, output: outT, total: totT };
      }
    }
    if (metrics.filesTouched) trace.metrics.filesTouched = metrics.filesTouched;
    if (metrics.error) trace.error = metrics.error;
  }

  trace.asciiTree = tr.generateAsciiTree(trace);
  var refs = ts.getStateRefs();
  if (!refs.completedTracesBySession[sessionId]) refs.completedTracesBySession[sessionId] = [];

  var existingIndex = -1;
  for (var i = 0; i < refs.completedTracesBySession[sessionId].length; i++) {
    if (refs.completedTracesBySession[sessionId][i].id === trace.id) {
      existingIndex = i;
      break;
    }
  }
  if (existingIndex >= 0) {
    refs.completedTracesBySession[sessionId][existingIndex] = trace;
  } else {
    refs.completedTracesBySession[sessionId].push(trace);
  }
  return trace;
}
