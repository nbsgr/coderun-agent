// ==========================================
// GENERATE IMAGE TOOL
// ==========================================

import * as pm from '../../providers/providerManager.js';
import * as mm from '../../media/mediaManager.js';

// Generate an image via configured provider and persist it in globalStorage/media
export async function* generateImageTool(args, context) {
  var prompt = args && args.prompt;
  if (!prompt) {
    yield { type: 'error', error: 'Missing required parameter: prompt' };
    return;
  }
  yield { type: 'action', action: 'Generating image: ' + String(prompt).substring(0, 60) + '...' };
  try {
    var cfg = (context && context.config) || {};
    var pCfg = Object.assign({}, cfg);
    if (args.model) pCfg.model = args.model;
    if (args.size) pCfg.size = args.size;
    var provider = pm.createProvider(pCfg);
    var imgResult = await provider.images(pCfg, prompt);
    if (!imgResult) throw new Error('No image returned from provider endpoint');
    var sId = (context && context.sessionId) || 'default';
    var saved = await mm.saveMediaFromDataOrUrl(null, sId, imgResult, 'png');
    var resPath = saved ? saved.filePath : (typeof imgResult === 'string' ? imgResult : 'Image generated');
    yield {
      type: 'result',
      result: 'Image generated successfully.\nFile: ' + resPath + '\nMarkdown: ![Generated Image](' + resPath + ')',
      media: {
        type: 'image',
        filePath: saved ? saved.filePath : null,
        filename: saved ? saved.filename : null,
        url: typeof imgResult === 'string' ? imgResult : null
      }
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to generate image: ' + err.message };
  }
}
