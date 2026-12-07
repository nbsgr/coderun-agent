// ==========================================
// GENERATED MEDIA FILE REPOSITORY
// ==========================================

import fs from 'fs';
import path from 'path';

// Ensure media storage directory exists on disk
export async function ensureMediaStorageDir(targetBase) {
  if (!targetBase) {
    return null;
  }
  var mediaDir = path.basename(targetBase) === 'media' ? targetBase : path.join(targetBase, 'media');
  try {
    await fs.promises.mkdir(mediaDir, { recursive: true });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  return mediaDir;
}

// Write a generated media binary buffer to disk
export async function writeMediaBuffer(outPath, buf) {
  await fs.promises.writeFile(outPath, buf);
  return outPath;
}

// Copy an existing media file safely to a workspace destination path
export async function copyMediaFile(sourcePath, destPath) {
  var destDir = path.dirname(destPath);
  await fs.promises.mkdir(destDir, { recursive: true });
  await fs.promises.copyFile(sourcePath, destPath);
  return destPath;
}
