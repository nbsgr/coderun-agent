// ==========================================
// SANDBOX FILE VERIFICATION PARITY
// ==========================================
import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as pa from 'node:path';
import * as ps from '../../src/extension/tools/pathSecurity.js';
import * as vm from '../../src/extension/execution/verificationManager.js';

// Execution and verification must agree even when the configured sandbox is outside the workspace.
async function verifySandboxTargets() {
  var root = await fs.mkdtemp(pa.join(os.tmpdir(), 'verify-sandbox-'));
  try {
    ps.setCustomSandboxRoot(pa.join(root, 'custom'));
    var workspace = pa.join(root, 'workspace');
    await fs.mkdir(workspace);
    var folder = '~/.coderun/sandbox/browser-demo';
    var file = folder + '/index.html';
    await fs.mkdir(ps.assertSafePath(folder, workspace));
    await fs.writeFile(ps.assertSafePath(file, workspace), 'demo');
    for (var action of ['create_folder', 'write_file', 'edit_file']) {
      var target = action === 'create_folder' ? folder : file;
      var result = await vm.verifyStep({ success: true }, { action, target }, workspace);
      at.equal(result.verified, true, JSON.stringify(result.checks));
    }
  } finally {
    ps.setCustomSandboxRoot(null);
    await fs.rm(root, { recursive: true, force: true });
  }
}

ts.test('home-relative sandbox targets use tool path resolution', verifySandboxTargets);
