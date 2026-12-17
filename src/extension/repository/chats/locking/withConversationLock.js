// ==========================================
// CROSS WINDOW JSONL SERIALIZATION
// ==========================================
import * as nt from 'node:net';
import * as cr from 'node:crypto';
import * as pa from 'node:path';
import * as tm from 'node:timers/promises';

// The operating system releases a Windows pipe or Linux abstract socket on exit.
export async function withConversationLock(dir, key, operation) {
  if (!dir || !['win32', 'linux'].includes(process.platform)) return await operation();
  var name = pa.resolve(dir, key);
  var windows = process.platform === 'win32';
  var hash = cr.createHash('sha256').update(windows ? name.toLowerCase() : name).digest('hex');
  var address = (windows ? '\\\\.\\pipe\\' : '\0') + 'coderun-' + hash;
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
  try {
    return await operation();
  } finally {
    server.close();
  }

  function rejectConnection(socket) { socket.destroy(); }
  function acquire(resolve, reject) {
    server.once('error', reject);
    server.listen({ path: address, exclusive: true }, resolve);
  }
}
