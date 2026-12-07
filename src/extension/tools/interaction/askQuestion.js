// ==========================================
// ASK QUESTION TOOL
// ==========================================

import * as qm from '../questionManager.js';

// Pause agent turn to ask the user a structured clarification question
export async function* askQuestionTool(args, context) {
  var question = (args && args.question) || '';
  var options = (args && args.options) || [];
  var sessionId = (context && context.sessionId) || 'default';
  var parentSessionId = (context && context.parentSessionId) || null;
  var rootSessionId = (context && context.rootSessionId) || null;
  var agentName = (context && context.agentName) || null;
  var agentType = (context && context.agentType) || null;
  var subagentName = (agentType === 'subagent' ? agentName : null);

  if (!question) {
    yield {
      type: 'tool_result',
      tool: 'ask_question',
      success: false,
      message: 'Missing required question parameter.'
    };
    return;
  }

  var rawSignal = (context && context.signal) ? context.signal : null;
  var abortTarget = (rawSignal && rawSignal.signal) ? rawSignal.signal : rawSignal;
  if (rawSignal && (rawSignal.aborted || rawSignal.stopped)) {
    yield {
      type: 'tool_result',
      tool: 'ask_question',
      success: false,
      question: question,
      cancelled: true,
      message: 'Question cancelled.'
    };
    return;
  }

  yield {
    type: 'action',
    action: 'ask_question',
    message: 'Asking user: ' + question
  };

  var qRecord = qm.createQuestion(
    question,
    options,
    sessionId,
    null,
    parentSessionId,
    rootSessionId,
    agentName,
    agentType
  );

  function onAbortQuestion() {
    qm.cancelQuestion(qRecord.id, 'Question cancelled.');
  }

  if (abortTarget && typeof abortTarget.addEventListener === 'function') {
    abortTarget.addEventListener('abort', onAbortQuestion, { once: true });
  }

  yield {
    type: 'ask_question',
    id: qRecord.id,
    question: question,
    options: options,
    sessionId: sessionId,
    parentSessionId: parentSessionId,
    rootSessionId: rootSessionId,
    agentName: agentName,
    agentType: agentType,
    subagentName: subagentName
  };

  try {
    var outcome = await qRecord.promise;
    if (outcome && outcome.answered) {
      yield {
        type: 'tool_result',
        tool: 'ask_question',
        success: true,
        questionId: qRecord.id,
        question: question,
        answer: outcome.answer,
        message: 'User answered: ' + outcome.answer
      };
    } else {
      var isTimedOut = Boolean(outcome && outcome.timedOut);
      var isCancelled = Boolean(outcome && outcome.cancelled);
      var unresolvedMsg = (outcome && outcome.message) || 'Question was not answered.';
      yield {
        type: 'question_resolved',
        id: qRecord.id,
        answered: false,
        timedOut: isTimedOut,
        cancelled: isCancelled,
        sessionId: sessionId,
        parentSessionId: parentSessionId,
        rootSessionId: rootSessionId,
        message: unresolvedMsg
      };
      yield {
        type: 'tool_result',
        tool: 'ask_question',
        success: false,
        questionId: qRecord.id,
        question: question,
        timedOut: isTimedOut,
        cancelled: isCancelled,
        message: unresolvedMsg
      };
    }
  } catch (err) {
    qm.cancelQuestion(qRecord.id, 'Question cancelled.');
    yield {
      type: 'question_resolved',
      id: qRecord.id,
      answered: false,
      timedOut: false,
      cancelled: true,
      sessionId: sessionId,
      parentSessionId: parentSessionId,
      rootSessionId: rootSessionId,
      message: err.message
    };
    yield {
      type: 'tool_result',
      tool: 'ask_question',
      success: false,
      questionId: qRecord.id,
      message: err.message
    };
  } finally {
    if (abortTarget && typeof abortTarget.removeEventListener === 'function') {
      abortTarget.removeEventListener('abort', onAbortQuestion);
    }
  }
}
