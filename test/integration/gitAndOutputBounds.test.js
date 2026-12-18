import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import * as git from '../../src/extension/context/workspace/gitIntelligence.js';
import { appendCappedOutput } from '../../src/extension/manager/terminal/outputBuffer.js';

async function literalDiff(t) {
  var calls = [];
  function capture(file, args, options, done) {
    calls.push({ file, args, options });
    done(null, 'ok', '');
  }
  var mock = t.mock.method(cp, 'execFile', capture);
  syncBuiltinESMExports();
  try {
    var name = 'folder/summary [draft] & notes.txt';
    at.equal(await git.getDiff(process.cwd(), name), 'ok');
    at.equal(calls[0].file, 'git');
    at.equal(calls[0].options.shell, false);
    at.deepEqual(calls[0].args, ['--literal-pathspecs', 'diff', '--', name]);
    await git.getDiff(process.cwd());
    at.deepEqual(calls[1].args, ['diff']);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
}

function outputTail() {
  var prior = 'p'.repeat(500000);
  for (var incoming of ['', 'abc', 'a'.repeat(500000), 'z'.repeat(1500000) + 'end', '🌻'.repeat(250000) + 'x']) {
    at.equal(appendCappedOutput(prior, incoming), (prior + incoming).slice(-500000));
  }
}

ts.test('git diff keeps the path as one literal argument without a shell', literalDiff);
ts.test('terminal cap preserves the exact UTF-16 suffix for oversized chunks', outputTail);
