import * as ts from 'node:test';
import * as at from 'node:assert/strict';
import * as vs from 'vscode';
import * as cf from '../../src/extension/agents/config/config.js';
import * as save from '../../src/extension/manager/settings/saveSettingsService.js';
import * as sm from '../../src/extension/repository/models/selectedModelStore.js';
import * as sr from '../../src/extension/manager/subagents/subagentRegistry.js';
import * as ds from '../../src/UI/manager/dashboard/dashboardState.js';
import * as ui from '../../src/UI/manager/settings/providerSettings.js';

function createContext() {
  var values = new Map();
  function get(name, fallback) {
    return values.get(name) ?? fallback;
  }
  async function update(name, value) {
    values.set(name, value);
  }
  return { globalState: { get, update }, secrets: { get } };
}

async function savePartial() {
  var context = createContext();
  var events = [];
  function postMessage(message) {
    events.push(message);
    return true;
  }
  var view = { postMessage };
  var defaults = { provider: 'openai', model: 'reviewer' };
  var limits = { maxDepth: 0, maxConcurrent: 2, maxIterations: 7, timeoutMs: 12345 };
  sr.configureLimits(limits);
  sr.configureSubagentDefaults(defaults);
  await sm.setSelectedProvider(context, 'openai');
  await sm.setSelectedModel(context, 'old-model');
  var settings = { provider: 'bedrock', baseUrl: 'us-east-1', apiType: 'openai', model: '' };
  await save.saveSettings({ settings }, view, context);
  at.deepEqual(sr.getLimits(), limits);
  at.deepEqual(sr.getSubagentDefaults(), defaults);
  at.equal(sm.getSelectedProvider(context), 'bedrock');
  at.equal(sm.getSelectedModel(context), '');
  at.equal(events.at(-1).settings.model, '');
  at.match(events[0].error, /Bedrock API key or select AWS credentials/);
  await save.saveSettings({ settings: { subagentMaxConcurrent: 3 } }, view, context);
  at.deepEqual(sr.getLimits(), { ...limits, maxConcurrent: 3 });
  at.deepEqual(sr.getSubagentDefaults(), defaults);
  await save.saveSettings({ settings: { subagentProvider: '', subagentModel: '' } }, view, context);
  at.deepEqual(sr.getSubagentDefaults(), { provider: '', model: '' });
}

function saveForm() {
  var before = { ...ds.state };
  var oldWindow = globalThis.window;
  var oldDocument = globalThis.document;
  var sent;
  var fields = {
    cfgProvider: 'bedrock', cfgBedrockRegion: 'us-east-1', cfgBedrockAuth: 'openai',
    cfgModel: '', cfgBaseUrl: '', cfgApiKey: '', cfgMaxIterations: '20', cfgStreaming: '', cfgShowThinking: ''
  };
  function getElementById(id) {
    return Object.hasOwn(fields, id) ? { value: fields[id], checked: true } : null;
  }
  function postMessage(message) {
    sent = message;
  }
  try {
    globalThis.document = { getElementById };
    globalThis.window = { VSCODE_API: { postMessage } };
    ds.state.settings = { provider: 'bedrock' };
    ds.state.isVsCode = true;
    ds.state.selectedProvider = 'openai';
    ds.state.selectedModel = 'old-model';
    ds.state.providerHasKeyMap = { bedrock: false };
    ui.handleSaveSettingsClick();
    at.equal(sent.type, 'saveSettings');
    at.equal(sent.apiKey, undefined);
    at.equal(ds.state.selectedModel, '');
    ds.state.providerHasKeyMap.bedrock = true;
    ui.handleSaveSettingsClick();
    at.equal(sent.apiKey, '');
    fields.cfgApiKey = 'replacement';
    ui.handleSaveSettingsClick();
    at.equal(sent.apiKey, 'replacement');
    fields.cfgBedrockAuth = 'aws-iam';
    ui.handleSaveSettingsClick();
    at.equal(sent.apiKey, undefined);
  } finally {
    Object.assign(ds.state, before);
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
  }
}

async function isolatedKeys() {
  var context = createContext();
  await context.globalState.update('coderun.apiKey', 'legacy');
  await context.globalState.update('coderun.apiKey.openai', 'openai-only');
  for (var name of ['compatible:other', 'bedrock', 'anthropic']) {
    var config = await cf.getProviderConfigByName(context, name);
    at.equal(config.apiKey, '');
  }
  at.equal((await cf.getProviderConfigByName(context, 'openai')).apiKey, 'openai-only');
  at.equal(await cf.getApiKey(context), 'legacy');
}

ts.test('a missing provider key never falls back to an unassigned secret', isolatedKeys);

async function namedConfig(t) {
  var context = createContext();
  function get(name, fallback) {
    if (name === 'streaming') return false;
    return fallback;
  }
  function getConfiguration() {
    return { get };
  }
  t.mock.method(vs.workspace, 'getConfiguration', getConfiguration);
  cf.invalidateCache();
  await cf.saveProviderConfig(context, 'bedrock', { apiType: 'aws-iam', baseUrl: 'us-east-1' });
  var cfg = await cf.getProviderConfigByName(context, 'bedrock');
  at.equal(cfg.needsKey, false);
  at.equal(cfg.streaming, false);
  at.equal(cf.getProviderConfig().streaming, false);
  at.equal(cf.needsApiKey('bedrock', 'openai'), true);
  cf.invalidateCache();
}

ts.test('partial settings preserve subagent overrides and clear stale model selections', savePartial);
ts.test('settings only clear a known key and never submit a hidden IAM key', saveForm);
ts.test('provider configuration carries streaming preference and IAM authentication', namedConfig);
