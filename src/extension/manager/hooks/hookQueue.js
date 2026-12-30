// ==========================================
// SERIALIZE CHECKPOINTS AND COMMANDS PER TARGET
// ==========================================
import * as pa from 'node:path';
import * as hp from './hookProcess.js';

var queues = new Map();

// A cancelled waiter must never release the active writer's slot.
export function acquire(ctx) {
  var path = pa.resolve(ctx.file);
  var key = process.platform === 'win32' ? path.toLowerCase() : path;
  var queue = queues.get(key) || [];
  queues.set(key, queue);
  function join(resolve) {
    var remove;
    function release() {
      if (queue[0] !== enter) return;
      queue.shift();
      if (queue.length) queue[0]();
      else queues.delete(key);
    }
    function enter() {
      remove?.();
      resolve(release);
    }
    function cancel() {
      var index = queue.indexOf(enter);
      if (index < 1) return;
      queue.splice(index, 1);
      remove?.();
      resolve(null);
    }
    queue.push(enter);
    if (queue.length === 1) enter();
    else remove = hp.watch(ctx, cancel);
  }
  return new Promise(join);
}
