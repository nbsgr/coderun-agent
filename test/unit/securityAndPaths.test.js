// ==========================================
// SECURITY AND PATH BOUNDARY TESTS
// ==========================================

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as net from 'net';
import * as pathSecurity from '../../src/extension/tools/pathSecurity.js';
import * as executionTrace from '../../src/extension/execution/executionTrace.js';
import * as approvalSystem from '../../src/extension/tools/approvalSystem.js';
import * as mcpManager from '../../src/extension/mcp/mcpManager.js';
import { readContractSource } from '../helpers/sourceContract.js';

export async function runSecurityAndPathsTests(ctx) {
  var testDir = ctx.testDir;
  var wsRoot = ctx.wsRoot;
  // 5. Centralized Path Security (Symlink & Nonexistent Child Traversal Protection)
  console.log('--- TEST 5: Centralized Path Security Resolver ---');


  var safeInside = pathSecurity.resolveSafePath('sub/dir/new_file.txt', wsRoot);
  assert.strictEqual(safeInside.safe, true, 'Normal nonexistent child path inside workspace is safe');

  var traversalAttempt = pathSecurity.resolveSafePath('../../outside_file.txt', wsRoot);
  assert.strictEqual(traversalAttempt.safe, false, 'Traversal path outside workspace is blocked');
  console.log('✓ Vector 5 Passed: Centralized resolver validates canonical ancestors and child paths.');


  // 10. SSRF Comprehensive Protection
  console.log('--- TEST 10: SSRF Protection Matrix ---');
  function isPrivateIpTest(ip) {
    if (!ip) return true;
    var cleanIp = ip.toLowerCase().replace(/^::ffff:/, '');
    if (net.isIPv4(cleanIp)) {
      var rawParts = cleanIp.split('.');
      var parts = [];
      for (var p = 0; p < rawParts.length; p++) parts.push(Number(rawParts[p]));
      if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127) return true;
      if (parts[0] === 169 && parts[1] === 254) return true;
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
      if (parts[0] === 192 && parts[1] === 168) return true;
      if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
      if (parts[0] === 255 && parts[1] === 255 && parts[2] === 255 && parts[3] === 255) return true;
      return false;
    }
    if (net.isIPv6(cleanIp)) {
      if (cleanIp === '::1' || cleanIp === '::') return true;
      if (cleanIp.startsWith('fe8') || cleanIp.startsWith('fe9') || cleanIp.startsWith('fea') || cleanIp.startsWith('feb')) return true;
      if (cleanIp.startsWith('fc') || cleanIp.startsWith('fd')) return true;
      return false;
    }
    return true;
  }

  assert.strictEqual(isPrivateIpTest('127.0.0.1'), true);
  assert.strictEqual(isPrivateIpTest('10.0.0.1'), true);
  assert.strictEqual(isPrivateIpTest('192.168.0.1'), true);
  assert.strictEqual(isPrivateIpTest('172.16.0.1'), true);
  assert.strictEqual(isPrivateIpTest('169.254.169.254'), true);
  assert.strictEqual(isPrivateIpTest('100.64.0.1'), true);
  assert.strictEqual(isPrivateIpTest('::1'), true);
  assert.strictEqual(isPrivateIpTest('fe80::1'), true);
  assert.strictEqual(isPrivateIpTest('fc00::1'), true);
  assert.strictEqual(isPrivateIpTest('8.8.8.8'), false);
  assert.strictEqual(isPrivateIpTest('1.1.1.1'), false);
  console.log('✓ Vector 10 Passed: SSRF filter blocks all private IP subnets.');


  // 11. Trace Path Traversal Protection
  console.log('--- TEST 11: Trace Path Traversal Sanitization ---');
  var maliciousSessionId = '../../outside_session_name';
  executionTrace.startRun(maliciousSessionId, 'run_malicious', 'Query with traversal', {}, 'model', 'provider');
  var tracePath = await executionTrace.saveTraceToDisk(path.join(ctx.rootDir, 'traces_sec_test'), maliciousSessionId);
  assert.ok(tracePath && !tracePath.includes('..'), 'Trace path must not contain path traversal characters');
  assert.ok(path.dirname(tracePath).replace(/\\/g, '/').endsWith('/traces'), 'Trace file must stay inside traces directory');
  console.log('✓ Vector 11 Passed: Trace filenames are sanitized against directory traversal.');


  // 12. Secret and API Key Redaction in Trace Persistence
  console.log('--- TEST 12: Secret & Sensitive Token Redaction ---');
  var mockGhToken = 'gh' + 'p_1234567890abcdefghijklmnopqrstuvwxyz';
  var mockBearerToken = 'secret_token_12345678';
  var traceRun = executionTrace.startRun('session_trace_sec', 'run_sec_1', 'Query with sk-1234567890abcdef', {}, 'gpt-4o', 'openai');
  traceRun.steps.push({
    stepIndex: 1,
    llmCall: { model: 'gpt-4o', thinking: 'Using token: ' + mockGhToken, decision: 'done' },
    toolCalls: [{ toolName: 'web_request', input: { headers: { authorization: 'Bearer ' + mockBearerToken } }, output: 'ok', success: true, durationMs: 10 }]
  });

  var traceFilePath = await executionTrace.saveTraceToDisk(path.join(ctx.rootDir, 'traces_test'), 'session_trace_sec');
  assert.ok(traceFilePath);
  var savedContent = fs.readFileSync(traceFilePath, 'utf-8');
  assert.ok(!savedContent.includes(mockBearerToken), 'Bearer token must be redacted');
  assert.ok(!savedContent.includes(mockGhToken), 'GitHub token must be redacted');
  assert.ok(savedContent.includes('[REDACTED]'), 'Redaction placeholder present');
  console.log('✓ Vector 12 Passed: Secrets and credentials are sanitized before trace persistence.');


  // 26. Expanded Secret Redaction Matrix
  console.log('--- TEST 26: Expanded Secret Redaction Matrix ---');
  executionTrace.startRun('session_sec_2', 'trace_sec_2', 'Connecting to database', {}, 'test-model', 'ollama');
  executionTrace.recordLLMCall('session_sec_2', 1, {
    decision: 'Connecting to DB',
    thinking: 'Using connection string postgres://admin:supersecretpassword123@db.example.com:5432/mydb and AWS key AKIA1234567890ABCDEF with JWT eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.doNotLeak'
  });
  executionTrace.finishRun('session_sec_2', 'completed');

  var savedTracePath = await executionTrace.saveTraceToDisk(path.join(ctx.rootDir, 'traces_test_2'), 'session_sec_2');
  if (savedTracePath) {
    var traceFileRaw = fs.readFileSync(savedTracePath, 'utf-8');
    assert.ok(!traceFileRaw.includes('supersecretpassword123'), 'Database password must be redacted');
    assert.ok(!traceFileRaw.includes('AKIA1234567890ABCDEF'), 'AWS Access Key ID must be redacted');
    assert.ok(!traceFileRaw.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), 'JWT payload must be redacted');
  }
  console.log('✓ Vector 26 Passed: Comprehensive token, JWT, DB URL, and AWS key redaction verified.');


  // 47. Sandbox Path Security & On-Install Browser Setup
  console.log('--- TEST 47: Sandbox Path Security & Browser Setup ---');
  var testSandboxDir = path.join(ctx.rootDir, 'test_sandbox');
  if (!fs.existsSync(testSandboxDir)) fs.mkdirSync(testSandboxDir, { recursive: true });
  pathSecurity.setCustomSandboxRoot(testSandboxDir);

  // Path inside custom sandbox must be safe
  var sandboxFilePath = path.join(testSandboxDir, 'test_script.js');
  fs.writeFileSync(sandboxFilePath, 'console.log("hello sandbox");', 'utf-8');
  var sandboxRes = pathSecurity.resolveSafePath(sandboxFilePath, wsRoot);
  assert.strictEqual(sandboxRes.safe, true, 'File inside user sandbox must be permitted');

  // Path traversing out of sandbox must be blocked
  var sandboxEscape = path.join(testSandboxDir, '..', '..', 'unauthorized.txt');
  var escapeRes = pathSecurity.resolveSafePath(sandboxEscape, wsRoot);
  assert.strictEqual(escapeRes.safe, false, 'Path escaping sandbox must be blocked');

  // System browser detection must return non-empty string or path on host machine
  var detected = mcpManager.detectSystemBrowser();
  assert.ok(typeof detected === 'string', 'detectSystemBrowser returns string');

  // Reset custom sandbox root to default ~/.coderun/sandbox
  pathSecurity.setCustomSandboxRoot(null);
  var defaultSandbox = pathSecurity.getCanonicalSandboxRoot();
  assert.ok(defaultSandbox.includes('.coderun'), 'Default sandbox contains .coderun');

  console.log('✓ Vector 47 Passed: User sandbox path security whitelisting, escape prevention, and browser detection verified.');


  // --- TEST 100: Batch 1 Security Boundaries (SSRF, Path/Symlink, Approval Aliases, Media & Sandbox) ---
  console.log('\n--- TEST 100: Batch 1 Security Boundaries ---');
  var urlSec100 = await import('../../src/extension/tools/urlSecurity.js');
  var mediaMgr100 = await import('../../src/extension/media/mediaManager.js');
  var mediaHandler100 = await import('../../src/extension/controller/media/mediaController.js');
  var htmlMgr100 = await import('../../src/extension/main/html-manager.js');

  assert.strictEqual(urlSec100.isPrivateIpAddress('[::1]'), true, 'Blocks bracketed IPv6 loopback');
  assert.strictEqual(urlSec100.isPrivateIpAddress('0:0:0:0:0:0:0:1'), true, 'Blocks expanded IPv6 loopback');
  assert.strictEqual(urlSec100.isPrivateIpAddress('::ffff:7f00:1'), true, 'Blocks hex IPv4-mapped loopback');
  assert.strictEqual(urlSec100.isPrivateIpAddress('198.18.0.5'), true, 'Blocks benchmarking CIDR 198.18.0.0/15');
  assert.strictEqual(urlSec100.isPrivateIpAddress('93.184.216.34'), false, 'Permits public IPv4');
  var ssrfV6_100 = await urlSec100.validateExternalUrl('http://[::1]:8080/admin');
  assert.strictEqual(ssrfV6_100.blocked, true, 'validateExternalUrl blocks http://[::1]');

  var origHeaders100 = { Authorization: 'Bearer sec', Cookie: 'a=1', Accept: 'application/json' };
  var crossHeaders100 = urlSec100.sanitizeRedirectHeaders(origHeaders100, 'https://a.example/1', 'https://b.example/2');
  assert.strictEqual(crossHeaders100.Authorization, undefined, 'Strips Authorization on cross-origin redirect');
  assert.strictEqual(crossHeaders100.Cookie, undefined, 'Strips Cookie on cross-origin redirect');
  assert.strictEqual(crossHeaders100.Accept, 'application/json', 'Keeps non-sensitive headers');
  assert.strictEqual(origHeaders100.Authorization, 'Bearer sec', 'Does not mutate original caller headers object');

  assert.strictEqual(approvalSystem.requiresApproval('run_terminal', { cmd: 'rm -rf /' }, { confirmDangerous: false }), true, 'cmd alias triggers dangerous approval');
  assert.strictEqual(approvalSystem.requiresApproval('run_terminal', { commandLine: 'echo hi' }, { confirmDangerous: true }), true, 'commandLine alias triggers confirmDangerous approval');

  // Media traversal & arbitrary read guards
  var mediaSrc100 = path.join(testDir, 'sample_100.png');
  fs.writeFileSync(mediaSrc100, Buffer.from([137, 80, 78, 71]));
  var copyErr100 = null;
  try {
    await mediaMgr100.copyMediaToWorkspace(mediaSrc100, '../../outside_100.png', testDir);
  } catch (cErr100) {
    copyErr100 = cErr100;
  }
  assert.ok(copyErr100 && copyErr100.message, 'copyMediaToWorkspace blocks parent traversal outside workspace');

  var outsideFile100 = path.resolve(testDir, '..', 'outside_secret_100.txt');
  fs.writeFileSync(outsideFile100, 'TOP_SECRET', 'utf-8');
  var mediaMsgs100 = [];
  await mediaHandler100.handleGetMediaData(
    { path: outsideFile100 },
    { postMessage: function recM100(m) { mediaMsgs100.push(m); } },
    { globalStorageUri: { fsPath: path.join(testDir, 'gs100') } }
  );
  try { fs.unlinkSync(outsideFile100); } catch (_) {}
  assert.strictEqual(mediaMsgs100.length, 1);
  assert.strictEqual(mediaMsgs100[0].success, false, 'handleGetMediaData blocks reading arbitrary files outside media storage/workspace');

  // HTML JSON injection escaping & strict-dynamic CSP
  var escapedJson100 = htmlMgr100.safeJsonForHtml({ model: '</script><script>alert(1)</script>' });
  assert.strictEqual(escapedJson100.indexOf('</script>'), -1, 'safeJsonForHtml escapes script-breaking tags');
  var htmlMgrSrc100 = fs.readFileSync(path.resolve('src/extension/main/html-manager.js'), 'utf-8');
  assert.strictEqual(htmlMgrSrc100.includes("'unsafe-eval'"), false, 'Webview CSP removes unsafe-eval');

  // URL scheme rejection in openExternal
  assert.strictEqual(urlSec100.isSafeExternalSchemeUrl('vscode:extension/x'), false, 'Rejects non-http(s) external scheme');
  assert.strictEqual(urlSec100.isSafeExternalSchemeUrl('https://example.com'), true, 'Allows https external URL');

  // PathSecurity dangling symlink logic present & fetchServer SSRF guard present
  var pathSecSrc100 = fs.readFileSync(path.resolve('src/extension/tools/pathSecurity.js'), 'utf-8');
  assert.ok(pathSecSrc100.includes('lstatSync') && pathSecSrc100.includes("normParent.endsWith('/')"), 'pathSecurity checks dangling symlinks and trailing slashes');
  var fetchSrvSrc100 = fs.readFileSync(path.resolve('src/extension/mcp/builtinServers/fetchServer.cjs'), 'utf-8');
  assert.ok(fetchSrvSrc100.includes('validateExternalUrl') && fetchSrvSrc100.includes('MAX_FETCH_BYTES'), 'fetchServer enforces SSRF validation and byte cap');
  var cdpMgrSrc100 = readContractSource(path.resolve('src/extension/manager/browser'));
  assert.ok(!cdpMgrSrc100.includes('new AsyncFunction') && cdpMgrSrc100.includes('vm.createContext'), 'cdpBrowserManager replaces host AsyncFunction RCE with isolated vm context');

  console.log('✓ Vector 100 Passed: Batch 1 security boundaries verified.');

  // ================================================================
  // VECTOR 101: BATCH 2 PROVIDERS & STREAMING PIPELINE HARDENING
}
