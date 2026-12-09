// ==========================================
// VISUAL SCREENSHOT OBSERVATION HELPER
// ==========================================

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

var MAX_VISUAL_IMAGE_BYTES = 4 * 1024 * 1024;

// Determine MIME type from captured image filename or extension
function resolveImageMimeType(filePath) {
  var ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

// Build a transient vision user message carrying newly captured screenshot images for model inspection
export async function buildScreenshotObservationMessage(results) {
  if (!Array.isArray(results) || results.length === 0) return null;

  var capturedImages = [];
  var capturedNames = [];

  for (var i = 0; i < results.length; i++) {
    var item = results[i];
    var res = item && item.result ? item.result : null;
    var mediaItems = (res && Array.isArray(res.mediaList) && res.mediaList.length > 0)
      ? res.mediaList
      : ((res && res.media) ? [res.media] : []);
    for (var mi = 0; mi < mediaItems.length; mi++) {
      var media = mediaItems[mi];
      if (!media || media.type !== 'image' || !media.filePath) continue;

      try {
        var stat = await fs.stat(media.filePath);
        if (!stat || stat.size <= 0 || stat.size > MAX_VISUAL_IMAGE_BYTES) continue;
        var buf = await fs.readFile(media.filePath);
        var mime = resolveImageMimeType(media.filePath);
        capturedImages.push('data:' + mime + ';base64,' + buf.toString('base64'));
        capturedNames.push(media.filename || path.basename(media.filePath));
      } catch (readImgErr) {
        console.debug('[VISUAL OBS] Skipped unreadable screenshot for model inspection:', readImgErr ? readImgErr.message : readImgErr);
      }
    }
  }

  if (capturedImages.length === 0) return null;

  return {
    role: 'user',
    kind: 'notice',
    source: 'tool_visual_observation',
    isSystemFeedback: true,
    images: capturedImages,
    content: '[SCREENSHOT CAPTURED — VISUAL INSPECTION ATTACHED]\nCaptured image(s): ' + capturedNames.join(', ') +
      '. Inspect the attached visual screenshot(s) carefully and describe what is rendered (layout, values, status messages, or visual issues).'
  };
}
