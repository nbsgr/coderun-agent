// questionCoordinator.js
// Resolves pending agent interactive user questions from webview responses.
// Pure functions, traditional function declarations only.

import * as qm from '../../tools/questionManager.js';

// ==========================================
// INTERACTIVE QUESTION RESOLUTION
// ==========================================

export function resolveQuestionAnswer(message) {
  var qRespSessionId = message.sessionId || message.conversationId || 'default';
  qm.resolveQuestion(message.questionId, message.answer, qRespSessionId);
}
