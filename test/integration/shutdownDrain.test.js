// ==========================================
// CHECK SHUTDOWN WRITER ORDERING
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as tm from 'node:timers/promises';
import * as sd from '../../src/extension/manager/chats/stopAndDrainRuns.js';
import * as sr from '../../src/extension/manager/subagents/subagentRegistry.js';
import * as gt from '../fixtures/subagents/createGate.js';

// A failed child cannot release the shutdown barrier while another writer is still active.
async function verifyDrain() {
  var records = sr.getRegistryState().subagents;
  var gate = gt.createGate();
  var finished = false;
  function observeFailure(error) {
    finished = true;
    return error;
  }
  records.failed = { result: {}, promise: Promise.reject(new Error('fixture')) };
  records.writing = { result: {}, promise: gate.promise };
  try {
    var pending = sd.stopAndDrainRuns().catch(observeFailure);
    await tm.setImmediate();
    at.equal(finished, false);
    gate.resolve();
    var error = await pending;
    at.equal(error.errors[0].message, 'fixture');
  } finally {
    gate.resolve();
    delete records.failed;
    delete records.writing;
  }
}
ts.test('shutdown waits for other writers before reporting failed commits', verifyDrain);
