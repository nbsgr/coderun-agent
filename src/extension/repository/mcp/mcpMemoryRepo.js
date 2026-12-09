// ==========================================
// SCOPED MCP MEMORY FILE REPOSITORY
// ==========================================

import * as fs from 'fs/promises';
import { existsSync, mkdirSync } from 'fs';
import * as path from 'path';

// Ensure parent directory exists before writing scoped MCP memory storage
function ensureParentDir(targetFile) {
  var dir = path.dirname(targetFile);
  if (!existsSync(dir)) {
    try {
      mkdirSync(dir, { recursive: true });
    } catch (err) {
      if (err && err.code !== 'EEXIST') {
        console.warn('[REPO:MCP_MEMORY] Failed creating directory:', err ? err.message : err);
      }
    }
  }
}

// Reset or initialize a scoped MCP memory graph file to empty state
export async function resetMemoryStorageFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return { success: false, message: 'No memory file path provided.' };
  }
  ensureParentDir(filePath);
  try {
    await fs.writeFile(filePath, '', 'utf8');
    return { success: true, filePath: filePath };
  } catch (writeErr) {
    console.error('[REPO:MCP_MEMORY] Failed resetting memory file:', writeErr ? writeErr.message : writeErr);
    return { success: false, message: writeErr ? writeErr.message : String(writeErr) };
  }
}
