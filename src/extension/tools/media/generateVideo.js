// ==========================================
// GENERATE VIDEO TOOL
// ==========================================

import * as pm from '../../providers/providerManager.js';
import * as mm from '../../media/mediaManager.js';

// Generate a video via configured provider and persist it in globalStorage/media
export async function* generateVideoTool(args, context) {
  var prompt = args && args.prompt;
  if (!prompt) {
    yield { type: 'error', error: 'Missing required parameter: prompt' };
    return;
  }
  yield { type: 'action', action: 'Generating video: ' + String(prompt).substring(0, 60) + '...' };
  try {
    var cfg = (context && context.config) || {};
    var pCfg = Object.assign({}, cfg);
    if (args.model) pCfg.model = args.model;
    if (args.size) pCfg.size = args.size;
    var provider = pm.createProvider(pCfg);
    var vidResult = await provider.videos(pCfg, prompt);
    if (!vidResult) throw new Error('No video returned from provider endpoint');
    var sId = (context && context.sessionId) || 'default';
    var saved = await mm.saveMediaFromDataOrUrl(null, sId, vidResult, 'mp4');
    var resPath = saved ? saved.filePath : (typeof vidResult === 'string' ? vidResult : 'Video generated');
    yield {
      type: 'result',
      result: 'Video generated successfully.\nFile: ' + resPath + '\nMarkdown: ![Generated Video](' + resPath + ')',
      media: {
        type: 'video',
        filePath: saved ? saved.filePath : null,
        filename: saved ? saved.filename : null,
        url: typeof vidResult === 'string' ? vidResult : null
      }
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to generate video: ' + err.message };
  }
}
