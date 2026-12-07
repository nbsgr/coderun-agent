// Verify retired provider credentials are removed without deleting unrelated user data.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { purgeRetiredQwenData } from '../../src/extension/manager/qwenCleanup.js';

var root = fs.mkdtempSync(path.join(os.tmpdir(), 'coderun-qwen-cleanup-test-'));
var storageRoot = path.join(root, 'globalStorage');
var extensionStorage = path.join(storageRoot, 'publisher.extension');
var tmpDir = path.join(root, 'tmp');
var hour = 60 * 60 * 1000;
var now = Date.now();

function makeContext(state, secrets) {
  var stateMap = new Map(Object.entries(state));
  var secretMap = new Map(Object.entries(secrets));

  function getState(key) {
    return stateMap.get(key);
  }

  async function updateState(key, value) {
    if (value === undefined) stateMap.delete(key);
    else stateMap.set(key, value);
  }

  async function deleteSecret(key) {
    secretMap.delete(key);
  }

  return {
    globalStorageUri: { fsPath: extensionStorage },
    globalState: { get: getState, update: updateState },
    secrets: { delete: deleteSecret },
    stateMap: stateMap,
    secretMap: secretMap
  };
}

function createTempProfile(name) {
  var profilePath = path.join(tmpDir, name);
  fs.mkdirSync(profilePath, { recursive: true });
  fs.writeFileSync(path.join(profilePath, 'cookie-data'), 'test');
  return profilePath;
}

fs.mkdirSync(extensionStorage, { recursive: true });
fs.mkdirSync(tmpDir, { recursive: true });

try {
  var context = makeContext(
    {
      'coderun.qwenFallbackCookie': 'retired-cookie',
      'qwen-coderun.fallbackCookie': 'legacy-cookie',
      coderun_someOtherSetting: 'keep'
    },
    {
      'coderun.apiKey.qwen': 'retired-secret',
      'coderun.apiKey.openai': 'keep'
    }
  );
  var cookieFile = path.join(storageRoot, 'qwen_extracted_cookie.txt');
  fs.writeFileSync(cookieFile, 'retired-cookie');
  var staleProfile = createTempProfile('coderun_qwen_login_' + String(now - 2 * hour));
  var unrelatedProfile = createTempProfile('other_app_profile_' + String(now - 2 * hour));
  var options = { tmpDir: tmpDir, now: now, globalStorageRoots: [storageRoot] };

  var result = await purgeRetiredQwenData(context, options);
  assert.strictEqual(result.errors.length, 0);
  assert.strictEqual(context.secretMap.has('coderun.apiKey.qwen'), false);
  assert.strictEqual(context.secretMap.get('coderun.apiKey.openai'), 'keep');
  assert.strictEqual(context.stateMap.has('coderun.qwenFallbackCookie'), false);
  assert.strictEqual(context.stateMap.has('qwen-coderun.fallbackCookie'), false);
  assert.strictEqual(context.stateMap.get('coderun_someOtherSetting'), 'keep');
  assert.strictEqual(fs.existsSync(cookieFile), false);
  assert.strictEqual(fs.existsSync(staleProfile), false);
  assert.strictEqual(fs.existsSync(unrelatedProfile), true);
  assert.strictEqual(context.stateMap.get('coderun.qwenDataPurged.v1'), true);

  var skipped = await purgeRetiredQwenData(context, options);
  assert.strictEqual(skipped.skipped, true);
  console.log('Retired Qwen credentials cleanup is targeted and idempotent.');

  var pendingContext = makeContext({}, {});
  var recentProfile = createTempProfile('coderun_qwen_captcha_' + String(now - 10 * 60 * 1000));
  var pendingResult = await purgeRetiredQwenData(pendingContext, options);
  assert.strictEqual(pendingResult.pending, 1);
  assert.strictEqual(fs.existsSync(recentProfile), true);
  assert.strictEqual(pendingContext.stateMap.has('coderun.qwenDataPurged.v1'), false);

  var retryResult = await purgeRetiredQwenData(pendingContext, {
    tmpDir: tmpDir,
    now: now + 2 * hour,
    globalStorageRoots: [storageRoot]
  });
  assert.strictEqual(retryResult.errors.length, 0);
  assert.strictEqual(fs.existsSync(recentProfile), false);
  assert.strictEqual(pendingContext.stateMap.get('coderun.qwenDataPurged.v1'), true);
  console.log('Recent temporary profiles remain until safe to remove, then cleanup retries.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
