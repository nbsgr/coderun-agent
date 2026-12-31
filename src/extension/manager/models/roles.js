import * as vs from 'vscode';
import * as cf from '../../agents/config/config.js';
import * as classifier from '../../providers/modelClassifier.js';
import * as caps from '../../providers/inputCapabilities.js';
import * as constants from '../../agents/config/constants.js';

export var names = ['planning','vision','review','summarization','completion','prediction'];

export function configured(role) {
  var settings = vs.workspace?.getConfiguration?.('coderun');
  var roles = settings?.get?.('modelRoles', {});
  return names.includes(role) && roles && Object.hasOwn(roles, role) ? roles[role] : null;
}

export async function resolve(context, role, source, target = configured(role)) {
  if (!target) return source;
  var id = target.provider;
  if (!names.includes(role) || typeof id !== 'string' || !target.model || typeof target.model !== 'string' ||
      !Object.hasOwn(constants.PROVIDER_DEFAULTS, id) && !id.startsWith('compatible:')) throw new Error('Invalid model role configuration.');
  var cfg = await cf.getProviderConfigByName(context, id);
  if (!target.baseUrl || cfg.baseUrl !== target.baseUrl || cfg.apiType !== target.apiType ||
      cfg.needsKey && !cfg.apiKey || classifier.extractModelModality(target.model) !== 'chat') {
    throw new Error('Check the saved provider, endpoint, API type and key for ' + role + '.');
  }
  cfg.model = target.model;
  await cf.loadInputs(cfg, true);
  if (role === 'vision' && caps.resolve(cfg).image === false) throw new Error('The assigned vision model cannot accept images.');
  if (source.enableTools !== false && caps.resolve(cfg).tools === false) throw new Error('The selected role model does not support tools.');
  for (var key of ['enableTools','requestBudget','tokenBudget','providerConcurrency','taskTimeLimitSeconds','agentProfile','resourcePreset','toolLoading','workingCeiling','tokenSaver']) {
    if (source[key] !== undefined) cfg[key] = source[key];
  }
  cfg.modelRole = role;
  return cfg;
}

export async function choose() {
  var role = await vs.window.showQuickPick(names, { title: 'Assign your current CodeRun provider and model to a role' });
  if (!role) return;
  var cfg = cf.getProviderConfig();
  if (!cfg.model) throw new Error('Select a model in CodeRun first.');
  var settings = vs.workspace.getConfiguration('coderun');
  var roles = { ...settings.get('modelRoles', {}) };
  var action = await vs.window.showQuickPick(['Use selected model','Remove override'], {
    title: role + ' · ' + cfg.provider + ' / ' + cfg.model, placeHolder: 'This endpoint may receive workspace content and charge for inference.' });
  if (!action) return;
  if (action === 'Remove override') delete roles[role];
  else roles[role] = { provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl, apiType: cfg.apiType };
  await settings.update('modelRoles', roles, vs.ConfigurationTarget.Global);
}