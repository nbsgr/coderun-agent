// ==========================================
// RUN OFFLINE CONTRACTS OR SCORE MATCHED EXTERNAL RESULTS
// ==========================================
import * as cp from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pt from 'node:path';
import * as sc from './scoreRuns.js';

async function offline() {
  var folder = await fs.mkdtemp(pt.join(os.tmpdir(), 'coderun-benchmark-'));
  var groups = ['agentReliability', 'applicationAcceptance', 'applicationRepair', 'taskContinuity', 'continuationWorkflow', 'subagentRestart', 'toolArgumentLimits'];
  var report = [];
  try {
    for (var group of groups) {
      var file = 'test/integration/' + group + '.test.js';
      var started = performance.now();
      var run = cp.spawnSync(process.execPath, ['--test', file], {
        env: { ...process.env, HOME: folder, USERPROFILE: folder, TMP: folder, TEMP: folder },
        encoding: 'utf8', timeout: 180000
      });
      report.push({ group, passed: run.status === 0, elapsedMs: Math.round(performance.now() - started) });
      if (run.status !== 0) {
        console.error(run.error || run.stdout + run.stderr);
        process.exitCode = 1;
      }
    }
  } finally {
    await fs.rm(folder, { recursive: true, force: true });
  }
  return report;
}

var path = process.argv[2];
var rows = path ? sc.compare(JSON.parse(await fs.readFile(path, 'utf8'))) : await offline();
console.log(JSON.stringify(rows, null, 2));
