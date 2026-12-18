// ==========================================
// CROSS WINDOW JSONL SERIALIZATION
// ==========================================
import * as ah from 'node:async_hooks';
import * as nt from 'node:net';
import * as cr from 'node:crypto';
import * as pa from 'node:path';
import * as tm from 'node:timers/promises';

var held = new ah.AsyncLocalStorage();

// Nested repository calls share the transaction only while its owner is alive.
export function ownsConversationLock(dir, key) {
  var active = held.getStore();
  return Boolean(dir && active?.live && active.name === pa.resolve(dir, key));
}

// The operating system releases a Windows pipe or Linux abstract socket on exit.
export async function withConversationLock(dir, key, operation) {
  if (!dir || ownsConversationLock(dir, key)) return await operation();
  var name = pa.resolve(dir, key);
  var windows = process.platform === 'win32';
  var hash = cr.createHash('sha256').update(process.platform === 'linux' ? name : name.toLowerCase()).digest('hex');
  var address = (windows ? '\\\\.\\pipe\\' : '\0') + 'coderun-' + hash;
  // Other Unix hosts lack abstract sockets. A loopback bind is also released on exit.
  var endpoint = windows || process.platform === 'linux'
    ? { path: address, exclusive: true }
    : { host: '127.0.0.1', port: 49152 + parseInt(hash.slice(0, 4), 16) % 16384, exclusive: true };
  var server;
  for (var attempt = 0; ; attempt++) {
    try {
      server = nt.createServer(rejectConnection);
      await new Promise(acquire);
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || attempt >= 600) throw error;
      await tm.setTimeout(50);
    }
  }
  var active = { name, live: true };
  try {
    return await held.run(active, operation);
  } finally {
    active.live = false;
    server.close();
  }

  function rejectConnection(socket) { socket.destroy(); }
  function acquire(resolve, reject) {
    server.once('error', reject);
    server.listen(endpoint, resolve);
  }
}
