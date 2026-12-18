import { argumentLimit } from './toolArgumentLimits.js';
// ==========================================
// SHARED TOOL RUNTIME HELPERS
// ==========================================

import * as crypto from 'crypto';
import * as of from './openVerifiedFile.js';
import * as ps from '../pathSecurity.js';

export var MAX_INSPECT_FILE_BYTES = 524288; // 512 KB cap for symbol/preview/review inspection
// Whole-file replacement must be able to reopen files created at the argument limit.
export var MAX_REPLACE_BYTES = argumentLimit('write_file');
export var MAX_MUTABLE_TEXT_BYTES = 5242880; // 5 MB cap for in-memory text mutations/diffs

// Read a UTF-8 file only if its byte size is within maxBytes
export async function readBoundedUtf8File(filePath, maxBytes, label) {
  return await of.readVerifiedFile(filePath, maxBytes, label, 'utf8');
}

// Compute SHA-256 hex digest of UTF-8 text
export function computeSha256(content) {
  return crypto.createHash('sha256').update(content || '', 'utf8').digest('hex');
}

// Escape regex special characters for literal whitespace-flexible matching
export function escapeStringForRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Create a deferred promise handle for user approval workflows
export function createDeferredPromise() {
  var deferred = {};
  function deferredPromise(resolve) {
    deferred.resolve = resolve;
  }
  deferred.promise = new Promise(deferredPromise);
  return deferred;
}

// Delay execution for retry backoff
export function sleep(ms) {
  function sleepPromise(resolve) {
    setTimeout(resolve, ms);
  }
  return new Promise(sleepPromise);
}

// Extract normalized workspace directory string from tool context
export function extractWorkspace(context) {
  if (typeof context === 'string') return context;
  if (!context) return '';
  var ws = context.workspace !== undefined ? context.workspace : context;
  if (typeof ws === 'string') return ws;
  if (ws && typeof ws === 'object') {
    return ws.fsPath || ws.workspace || ws.path || '';
  }
  return '';
}

// Validate and resolve a relative or absolute path inside the workspace or sandbox
export function resolveToolPath(workspace, relOrAbsPath) {
  var ws = extractWorkspace(workspace);
  return ps.assertSafePath(relOrAbsPath, ws);
}
