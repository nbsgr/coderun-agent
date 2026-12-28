// ==========================================
// IGNORE LATE MEDIA RESPONSES AFTER STOP
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as as from '../../src/extension/agents/state/agentState.js';
import * as mr from '../../src/extension/agents/orchestration/mediaRuntime.js';
import * as ae from '../../src/extension/manager/agent/apiErrorFormatter.js';

// Simulate cancellation while the provider request is in flight.
async function checkMediaCancellation() {
  var sid = 'child-media-stop';
  var events = [];
  async function generate() {
    as.transition('stopped', sid);
    return 'late response';
  }
  function sendEvent(event) {
    events.push(event);
  }
  var provider = { images: generate, videos: generate };
  for (var type of ['image', 'video']) {
    as.reset(sid);
    as.transition('thinking', sid);
    events.length = 0;
    var result = await mr.handleDirectGeneration(type, provider, {}, 'prompt', sid, {}, sendEvent, []);
    at.equal(result.stopped, true);
    at.equal(as.getState(sid), 'stopped');
    at.equal(events.length, 1);
    at.equal(events[0].status, 'generating_' + type);
    events.length = 0;
    as.reset(sid);
    as.transition('thinking', sid);
    var message = 'model is a video model';
    if (type === 'image') message = 'model is an image model';
    at.equal(await ae.attemptMediaAutoRecovery(message, provider, {}, 'prompt', sid, sendEvent), null);
    at.equal(as.getState(sid), 'stopped');
    at.equal(events.length, 1);
    at.equal(events[0].status, 'generating_' + type);
  }
}

ts.test('late direct and fallback media responses cannot complete stopped children', checkMediaCancellation);
