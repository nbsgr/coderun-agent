// questionController.js
// Pure controller routing user answers back to pending interactive agent questions.
// Pure functions, traditional function declarations only.

import * as qc from '../../manager/questions/questionCoordinator.js';

// ==========================================
// INTERACTIVE QUESTIONS CONTROLLER
// ==========================================

export function handleQuestionResponse(message) {
  return qc.resolveQuestionAnswer(message);
}
