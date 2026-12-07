// ==========================================
// DRAG BROWSER ELEMENT TOOL
// ==========================================

import * as bm from '../../manager/vscodeBrowserToolsManager.js';
import * as bh from './browserResultHelper.js';

// Drag a browser element from a source selector/ref to a target selector/ref
export async function* dragElementTool(args) {
  var sourceSelector = args && (args.sourceSelector || args.fromRef) ? String(args.sourceSelector || args.fromRef).trim() : '';
  var targetSelector = args && (args.targetSelector || args.toRef) ? String(args.targetSelector || args.toRef).trim() : '';
  if (!sourceSelector || !targetSelector) {
    yield { type: 'error', error: 'Missing required parameters: sourceSelector/fromRef and targetSelector/toRef' };
    return;
  }

  yield { type: 'action', action: 'Dragging element: ' + sourceSelector + ' to ' + targetSelector };

  try {
    var result = await bm.drag(sourceSelector, targetSelector, args && args.pageId, {
      fromRef: args && args.fromRef,
      toRef: args && args.toRef
    });
    yield {
      type: 'result',
      result: bh.capBrowserResult(result.message)
    };
  } catch (err) {
    yield { type: 'error', error: 'Failed to drag element: ' + err.message };
  }
}
