import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import { buildImagePrompt } from '../../src/extension/agents/orchestration/buildImagePrompt.js';

function checkContextSelection() {
  var model = 'agnes-image-2.5-flash';
  var history = [
    { role: 'user', content: 'unrelated conversation' },
    { role: 'user', model, content: 'Draw a fox that has its own boat' },
    { role: 'assistant', media: { type: 'image' }, content: 'private file path' }
  ];
  for (var i = 0; i < 12; i++) {
    history.push({ role: 'user', model, content: 'Add flag ' + i });
    history.push({ role: 'assistant', media: { type: 'image' } });
  }
  history.push({ role: 'user', model, content: 'Draw a canceled scene' });
  history.push({ role: 'assistant', turnError: true, content: 'provider failure' });
  history.push({ role: 'tool', content: 'tool output' });
  history.push({ role: 'assistant', content: 'Use gold. ' + 'x'.repeat(4000) });
  history.push({ role: 'user', msgId: 'current', content: 'Could you make it brighter?' });
  var prompt = buildImagePrompt(history.at(-1).content, history, 'current');
  at.match(prompt, /fox that has its own boat/);
  at.match(prompt, /Add flag 11/);
  at.match(prompt, /Use gold/);
  at.doesNotMatch(prompt, /unrelated|private|failure|canceled|tool output/);
  at.equal(prompt.split('brighter').length, 2);
  at.ok(prompt.length < 4000);
  for (var fresh of ['Draw a cat that wears a hat', 'Now draw a new castle', 'Draw a wolf with its cub']) {
    at.equal(buildImagePrompt(fresh, history), fresh);
  }
}

ts.test('image edits retain the subject across long conversations and exclude unrelated turns', checkContextSelection);
