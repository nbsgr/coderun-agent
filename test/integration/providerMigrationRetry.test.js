import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as pp from '../../src/extension/repository/settings/providerProfileStore.js';

// Simulate one unavailable secret alongside a successful migration.
async function retryMigration() {
  var raw = JSON.stringify({ a: { apiKey: 'alpha' }, b: { apiKey: 'beta' }, c: { apiKey: 'gamma' } });
  var secrets = {};
  var offline = true;
  function read() {
    return raw;
  }
  function update(key, value) {
    raw = value;
  }
  function get(key) {
    if (offline && key.endsWith('.c')) throw new Error('read failed');
    return secrets[key];
  }
  function store(key, value) {
    if (offline && key.endsWith('.a')) throw new Error('write failed');
    secrets[key] = value;
  }
  function remove(key) {
    delete secrets[key];
  }
  var ctx = { globalState: { get: read, update }, secrets: { get, store, delete: remove } };
  var migration = pp.migrateLegacyProviderApiKeys(ctx);
  var save = pp.saveProviderProfile(ctx, 'a', { model: 'changed', apiKey: 'never save this' });
  at.equal((await migration).migrated, 1);
  await save;
  await pp.deleteProviderProfile(ctx, 'b');
  at.equal(JSON.parse(raw).a.apiKey, 'alpha');
  at.equal(JSON.parse(raw).a.model, 'changed');
  at.equal(JSON.parse(raw).c.apiKey, 'gamma');
  at.equal(pp.getSavedProviderProfile(ctx, 'a').apiKey, undefined);
  at.equal(secrets['coderun.apiKey.b'], 'beta');
  delete ctx.secrets.store;
  offline = false;
  at.equal((await pp.migrateLegacyProviderApiKeys(ctx)).migrated, 0);
  at.equal(JSON.parse(raw).a.apiKey, 'alpha');
  ctx.secrets.store = store;
  await pp.changeProviderKey(ctx, 'c', null);
  at.equal((await pp.migrateLegacyProviderApiKeys(ctx)).migrated, 1);
  at.equal(secrets['coderun.apiKey.a'], 'alpha');
  at.equal(secrets['coderun.apiKey.c'], undefined);
  at.equal(raw.includes('apiKey'), false);
}
ts.test('provider migration preserves deferred keys across profile writes, retry and explicit removal', retryMigration);
