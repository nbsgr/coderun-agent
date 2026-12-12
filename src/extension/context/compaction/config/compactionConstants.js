// ==========================================
// COMPACTION ENGINE TUNABLE CONSTANTS
// ==========================================

export var COMPACTION_CONSTANTS = {
  TRIGGER: 0.80,
  EMERGENCY_IN_LOOP_TRIGGER: 0.92,
  TARGET: 0.50,
  RECENT_BAND: 0.15,
  PROTECTED_TAIL_MAX_EXCHANGES: 6,
  PROTECTED_TAIL_MIN_EXCHANGES: 2,
  PROTECTED_TAIL_MAX_PCT: 0.20,
  STAGE2_NONREPRO_CAP: 3000,
  ARG_STRING_CAP: 1000,
  PROMPT_BLOB_CAP: 8000,
  NARRATION_HEAD: 250,
  NARRATION_TAIL: 150,
  FOLD_PROMPT_CAP: 400,
  FIRST_PROMPT_CAP: 2000,
  FOLD_TOOLS_PER_GROUP: 12,
  LEDGER_MAX_PCT: 0.06,
  WORKING_CEILING_DEFAULT: 1000000
};

var _loggedPolicy = false;

// Log resolved compaction policy constants once per session under [TRACE]
export function logCompactionPolicyOnce() {
  if (_loggedPolicy) return false;
  _loggedPolicy = true;
  console.log('[TRACE] Compaction policy loaded: ' + JSON.stringify(COMPACTION_CONSTANTS));
  return true;
}
