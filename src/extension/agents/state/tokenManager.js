function readTokenCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function extractUsage(response) {
  if (!response || typeof response !== 'object') return null;
  var usage = response.usage && typeof response.usage === 'object' ? response.usage : response;
  var inputTokens = readTokenCount(usage.prompt_tokens);
  if (inputTokens === null) inputTokens = readTokenCount(usage.input_tokens);
  var outputTokens = readTokenCount(usage.completion_tokens);
  if (outputTokens === null) outputTokens = readTokenCount(usage.output_tokens);

  var inputReported = inputTokens !== null;
  var outputReported = outputTokens !== null;
  inputTokens = inputReported ? inputTokens : 0;
  outputTokens = outputReported ? outputTokens : 0;

  var totalTokens = inputReported && outputReported ? readTokenCount(usage.total_tokens) : null;
  if (totalTokens === null) totalTokens = inputTokens + outputTokens;

  var cachedInputTokens = readTokenCount(usage.cached_input_tokens);
  if (cachedInputTokens === null) {
    cachedInputTokens = readTokenCount(usage.cache_read_input_tokens);
  }
  if (cachedInputTokens === null && usage.prompt_tokens_details && typeof usage.prompt_tokens_details === 'object') {
    cachedInputTokens = readTokenCount(usage.prompt_tokens_details.cached_tokens);
  }
  if (cachedInputTokens === null && usage.input_tokens_details && typeof usage.input_tokens_details === 'object') {
    cachedInputTokens = readTokenCount(usage.input_tokens_details.cached_tokens);
  }
  var cacheReported = usage.cache_reported !== false && Number.isSafeInteger(cachedInputTokens);
  if (!inputReported && !outputReported && !cacheReported) return null;
  if (!cacheReported) cachedInputTokens = 0;
  if (inputReported && cachedInputTokens > inputTokens) {
    cacheReported = false;
    cachedInputTokens = 0;
  }

  var reasoningTokens = readTokenCount(usage.reasoning_tokens);
  var reasoningReported = reasoningTokens !== null;
  if (!reasoningReported) reasoningTokens = 0;

  return {
    inputTokens: inputTokens,
    outputTokens: outputTokens,
    totalTokens: Math.max(totalTokens, inputTokens + outputTokens),
    cacheReported: cacheReported,
    cachedInputTokens: cachedInputTokens,
    reasoningTokens: reasoningTokens,
    reasoningReported,
    inputReported: inputReported,
    outputReported: outputReported
  };
}

function getContextUsage(contextLimit, estimatedInput, reservedOutput) {
  var limit = readTokenCount(contextLimit);
  var input = readTokenCount(estimatedInput);
  var output = readTokenCount(reservedOutput);
  if (limit === null || limit <= 0 || input === null || output === null) {
    throw new Error('Invalid context usage parameters');
  }

  var requiredTokens = input + output;
  return {
    contextLimit: limit,
    estimatedInput: input,
    reservedOutput: output,
    requiredTokens: requiredTokens,
    remainingTokens: limit - requiredTokens,
    utilization: (requiredTokens / limit) * 100,
    exceedsLimit: requiredTokens > limit
  };
}

function createTokenManager() {
  var sessionUsage = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    apiCalls: 0,
    unreportedCalls: 0
  };
  var currentRequest = null;

  function countOperation(kind) {
    if (kind === 'count') sessionUsage.countCalls = (sessionUsage.countCalls || 0) + 1;
    if (kind === 'upload') sessionUsage.uploadCalls = (sessionUsage.uploadCalls || 0) + 1;
  }

  function getSessionUsage() {
    return {
      inputTokens: sessionUsage.inputTokens,
      outputTokens: sessionUsage.outputTokens,
      totalTokens: sessionUsage.totalTokens,
      contextTokens: sessionUsage.inputTokens + sessionUsage.outputTokens,
      cachedInputTokens: sessionUsage.cachedInputTokens,
      reasoningTokens: sessionUsage.reasoningTokens,
      estimatedInputTokens: sessionUsage.estimatedInputTokens,
      estimatedOutputTokens: sessionUsage.estimatedOutputTokens,
      apiCalls: sessionUsage.apiCalls,
      requests: sessionUsage.apiCalls,
      count_calls: sessionUsage.countCalls || 0,
      upload_calls: sessionUsage.uploadCalls || 0,
      failed_calls: sessionUsage.failedCalls || 0,
      interrupted_calls: sessionUsage.interrupted || 0,
      retries: sessionUsage.retries || 0,
      unreportedCalls: sessionUsage.unreportedCalls,
      prompt_tokens: sessionUsage.inputTokens,
      completion_tokens: sessionUsage.outputTokens,
      total_tokens: sessionUsage.totalTokens,
      context_tokens_total: sessionUsage.inputTokens + sessionUsage.outputTokens,
      cached_input_tokens: sessionUsage.cachedInputTokens,
      reasoning_tokens: sessionUsage.reasoningTokens,
      estimated_prompt_tokens: sessionUsage.estimatedInputTokens,
      estimated_completion_tokens: sessionUsage.estimatedOutputTokens,
      usage_estimated: sessionUsage.estimatedInputTokens > 0 || sessionUsage.estimatedOutputTokens > 0
    };
  }

  function getCurrentUsage() {
    if (!currentRequest) return null;
    return {
      inputTokens: currentRequest.inputTokens,
      outputTokens: currentRequest.outputTokens,
      totalTokens: currentRequest.totalTokens,
      cachedInputTokens: currentRequest.cachedInputTokens,
      reasoningTokens: currentRequest.reasoningTokens,
      inputReported: currentRequest.inputReported,
      outputReported: currentRequest.outputReported,
      prompt_tokens: currentRequest.inputTokens,
      completion_tokens: currentRequest.outputTokens,
      total_tokens: currentRequest.totalTokens,
      cache_reported: currentRequest.cacheReported,
      cached_input_tokens: currentRequest.cachedInputTokens,
      reasoning_tokens: currentRequest.reasoningTokens,
      reasoning_reported: Boolean(currentRequest.reasoningReported),
      context_tokens: currentRequest.inputTokens + currentRequest.outputTokens,
      context_tokens_estimated: !(currentRequest.inputReported && currentRequest.outputReported)
    };
  }

  function beginRequest() {
    if (currentRequest) {
      throw new Error('Cannot begin a token usage request before completing the current request');
    }
    sessionUsage.apiCalls++;
    currentRequest = {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      cacheReported: false,
      inputReported: false,
      outputReported: false
    };
    return getSessionUsage();
  }

  function updateUsage(response) {
    if (!currentRequest) {
      throw new Error('Cannot record token usage without an active request');
    }
    var usage = extractUsage(response);
    if (!usage) return null;

    var priorInput = currentRequest.inputTokens;
    var priorOutput = currentRequest.outputTokens;
    var priorTotal = currentRequest.totalTokens;
    var priorCached = currentRequest.cachedInputTokens;
    var priorReasoning = currentRequest.reasoningTokens;

    currentRequest.inputTokens = Math.max(priorInput, usage.inputTokens);
    currentRequest.outputTokens = Math.max(priorOutput, usage.outputTokens);
    currentRequest.totalTokens = Math.max(
      priorTotal,
      usage.totalTokens,
      currentRequest.inputTokens + currentRequest.outputTokens
    );
    // Some streams send the cache read separately from the prompt count.
    if (usage.cacheReported) currentRequest.cacheRead = usage.cachedInputTokens;
    currentRequest.cacheReported = currentRequest.inputReported || usage.inputReported
      ? currentRequest.cacheRead != null && currentRequest.cacheRead <= currentRequest.inputTokens
      : false;
    currentRequest.reasoningReported ||= usage.reasoningReported;
    currentRequest.cachedInputTokens = currentRequest.cacheReported ? currentRequest.cacheRead : 0;
    currentRequest.reasoningTokens = Math.max(priorReasoning, usage.reasoningTokens);
    currentRequest.inputReported = currentRequest.inputReported || usage.inputReported;
    currentRequest.outputReported = currentRequest.outputReported || usage.outputReported;

    sessionUsage.inputTokens += currentRequest.inputTokens - priorInput;
    sessionUsage.outputTokens += currentRequest.outputTokens - priorOutput;
    sessionUsage.totalTokens += currentRequest.totalTokens - priorTotal;
    sessionUsage.cachedInputTokens += currentRequest.cachedInputTokens - priorCached;
    sessionUsage.reasoningTokens += currentRequest.reasoningTokens - priorReasoning;

    return {
      currentUsage: getCurrentUsage(),
      sessionUsage: getSessionUsage()
    };
  }

  function endRequest(estimatedInput, estimatedOutput, outcome) {
    if (!currentRequest) {
      throw new Error('Cannot complete token usage without an active request');
    }
    var estimatedInputCount = readTokenCount(estimatedInput);
    var estimatedOutputCount = readTokenCount(estimatedOutput);
    if (estimatedInputCount === null) estimatedInputCount = 0;
    if (estimatedOutputCount === null) estimatedOutputCount = 0;

    var inputEstimated = !currentRequest.inputReported;
    var outputEstimated = !currentRequest.outputReported;
    var reported = !inputEstimated && !outputEstimated;
    var finalCurrentUsage = getCurrentUsage();
    var failed = outcome && outcome !== 'completed';
    if (failed) {
      sessionUsage.failedCalls = (sessionUsage.failedCalls || 0) + 1;
      if (outcome === 'retried') sessionUsage.retries = (sessionUsage.retries || 0) + 1;
      if (outcome === 'interrupted') sessionUsage.interrupted = (sessionUsage.interrupted || 0) + 1;
      finalCurrentUsage.unknownUsage = !reported;
    }
    if (!failed && (inputEstimated || outputEstimated)) {
      sessionUsage.unreportedCalls++;
      if (inputEstimated) sessionUsage.estimatedInputTokens += estimatedInputCount;
      if (outputEstimated) sessionUsage.estimatedOutputTokens += estimatedOutputCount;
      finalCurrentUsage.context_tokens = currentRequest.inputTokens + currentRequest.outputTokens +
        (inputEstimated ? estimatedInputCount : 0) + (outputEstimated ? estimatedOutputCount : 0);
      finalCurrentUsage.context_tokens_estimated = true;
      finalCurrentUsage.estimated_input_tokens = inputEstimated ? estimatedInputCount : 0;
      finalCurrentUsage.estimated_output_tokens = outputEstimated ? estimatedOutputCount : 0;
    }
    currentRequest = null;
    return {
      currentUsage: finalCurrentUsage,
      sessionUsage: getSessionUsage(),
      reported: reported
    };
  }

  function resetSessionUsage() {
    if (currentRequest) {
      throw new Error('Cannot reset token usage while a request is active');
    }
    sessionUsage = {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      estimatedInputTokens: 0,
      estimatedOutputTokens: 0,
      apiCalls: 0,
      unreportedCalls: 0
    };
  }

  return {
    countOperation,
    beginRequest: beginRequest,
    updateUsage: updateUsage,
    endRequest: endRequest,
    getCurrentUsage: getCurrentUsage,
    getSessionUsage: getSessionUsage,
    resetSessionUsage: resetSessionUsage
  };
}

export {
  createTokenManager,
  extractUsage,
  getContextUsage
};
