// ==========================================
// UNIFIED TOOL BOOTSTRAP AND REGISTRATION
// ==========================================

import * as tr from './toolRegistry.js';
import * as tc from './registry/toolCatalog.js';
import * as bt from './browser/registerBrowserTools.js';

export { normalizeLineBreaks, findFuzzyLineMatch } from './shared/fuzzyMatch.js';
export { speakTool as speak } from './interaction/speak.js';
export { generateImageTool as generate_image } from './media/generateImage.js';
export { generateVideoTool as generate_video } from './media/generateVideo.js';

function registerDescriptor(name, handler, opts) {
  opts = opts || {};
  var isReadOnly = opts.readOnly || false;
  var isMutation = opts.mutation || false;
  var sideEffect = opts.sideEffect || (isReadOnly ? 'none' : (isMutation ? 'mutation' : 'unknown'));
  var concurrency = opts.concurrency || (isReadOnly ? 'parallel-safe' : 'serialized');
  tr.register({
    name: name,
    handler: handler,
    aliases: opts.aliases || [],
    category: opts.category || 'utility',
    description: opts.description || '',
    parameters: opts.parameters || {},
    required: opts.required || [],
    hidden: opts.hidden || false,
    readOnly: isReadOnly,
    mutation: isMutation,
    sideEffect: sideEffect,
    concurrency: concurrency,
    metadata: {
      dangerous: opts.dangerous || false,
      needsPermission: opts.needsPermission || opts.dangerous || false,
      hidden: opts.hidden || false,
      category: opts.category || 'utility',
      timeout: opts.timeout || 30000,
      rootOnly: opts.rootOnly || false,
      readOnly: isReadOnly,
      mutation: isMutation,
      sideEffect: sideEffect,
      concurrency: concurrency
    }
  });
}

// Register all built-in tools and VS Code browser tools into toolRegistry
export function registerAllTools() {
  var descriptors = tc.getBuiltinToolDescriptors();
  for (var i = 0; i < descriptors.length; i++) {
    var d = descriptors[i];
    registerDescriptor(d.name, d.handler, d);
  }
  bt.registerVscodeBrowserTools(registerDescriptor);
  console.log('[TOOLS] Registered ' + tr.count() + ' tools in ' + tr.listCategories().length + ' categories');
}
