// ==========================================
// CHECKSUM AND SEQUENCE VALIDATION FOR TURN RECOVERY
// ==========================================
import * as fs from 'node:fs';
import * as rl from 'node:readline';
import * as cr from 'node:crypto';

// Reject gaps or corruption. Never replay a corrupt suffix as valid history.
export async function* readTurnEvents(file) {
  var stream = fs.createReadStream(file);
  var lines = rl.createInterface({ input: stream, crlfDelay: Infinity });
  var expected = 1;
  var owner;
  try {
    for await (var line of lines) {
      var body = line.slice(65);
      var digest = cr.createHash('sha256').update(body).digest('hex');
      if (digest !== line.slice(0, 64)) throw new Error('Journal checksum failed at event ' + expected);
      var event = JSON.parse(body);
      if (!owner) owner = event;
      if (event.version !== 1 || event.sequence !== expected++ || event.conversationId !== owner.conversationId || event.runId !== owner.runId) {
        throw new Error('Journal event identity mismatch');
      }
      yield event;
    }
  } catch (error) {
    if (error instanceof SyntaxError || /^Journal (checksum|event identity)/.test(error.message)) error.journalDamage = true;
    throw error;
  } finally {
    lines.close();
    stream.destroy();
  }
}
