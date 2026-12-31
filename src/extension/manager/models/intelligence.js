import * as behavior from '../../repository/settings/modelBehaviorStore.js';
import * as vs from 'vscode';
import * as cf from '../../agents/config/config.js';
import * as caps from '../../providers/inputCapabilities.js';
import * as store from '../../providers/inputCapabilityStore.js';
import * as journal from '../../repository/modelJournal.js';
import * as views from '../../main/agentview-manager.js';
import * as wr from '../../controller/ipc/webviewResponder.js';
import * as classifier from '../../providers/modelClassifier.js';
import * as policy from '../../../UI/manager/models/attachmentSupport.js';

export function warn(message) {
  vs.window.showWarningMessage(message);
}

function changed(config) {
  views.broadcastToAllWebviews({ type: 'modelInputsChanged', provider: config.provider, model: config.model });
}

export async function confirmInput(config, result) {
  var decisions = {};
  for (var kind of result.choices) {
    var name = kind === 'multiple_images' ? 'Multiple images (' + result.images + ')' : kind.toUpperCase();
    var reason = result.reason.replace(/https?:\/\/\S+|Bearer\s+\S+|sk-[\w-]+/gi, '[redacted]');
    var detail = ['Provider  ' + config.provider, 'Model  ' + config.model, 'Input  ' + name,
      '', 'Provider response', reason, '', 'Skip leaves this setting unchanged.'].join('\n');
    var answer = await vs.window.showInformationMessage('Does this model accept ' + name + '?',
      { modal: true, detail }, 'Yes', 'No', 'Skip');
    if (answer === 'Yes' || answer === 'No') decisions[kind] = answer === 'Yes';
    if (!answer) break;
  }
  if (Object.keys(decisions).length) {
    await store.track(store.edit(config, 'confirm', decisions));
    changed(config);
  }
}

export async function handle(ctx) {
  var { provider, model, action, requestId, changes, cursor, identity, seq } = ctx.message;
  var result = { type: 'intelligenceResult', provider, model, action, requestId };
  try {
    if (typeof provider !== 'string' || !provider || typeof model !== 'string' || model.length > 2048) {
      throw new Error('Select a provider and model.');
    }
    var config = await cf.getProviderConfigByName(ctx.context, provider, { metadataOnly: true });
    config.model = model;
    var file = store.address(config).file;
    result.identity = journal.digest(file);
    if (action === 'resetBehavior' && model && result.identity === identity) await behavior.resetModel(config);
    result.behavior = behavior.history(config);
    if (action === 'catalog') {
      result.models = [...(await store.catalog(config)).keys()];
    } else if (model) {
      if (action === 'save' || action === 'reset') {
        if (identity !== result.identity) throw new Error('Provider changed. Reload before saving.');
        var update = {};
        for (var key of policy.inputKeys) {
          if (Object.hasOwn(changes, key)) update[key] = changes[key];
        }
        await store.edit(config, action, update, seq);
        changed(config);
      }
      if (action === 'history') {
        if (identity !== result.identity) throw new Error('Provider changed. Reload history.');
        var page = await journal.page(file, Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : undefined, 10);
        result.history = [];
        for (var row of page.rows) {
          var operation = row.operation;
          var inputs = [];
          for (var input of operation.inputs || []) {
            var value = operation.op === 'accepted' ? true : row.state.overrides[input];
            inputs.push(input + ' ' + (value === null ? 'Auto' : value ? 'Yes' : 'No'));
          }
          var values = {};
          for (var name of policy.inputKeys) {
            if (Object.hasOwn(row.state.overrides, name)) values[name] = row.state.overrides[name];
          }
          result.history.push({ at: row.at, seq: row.seq, values,
            operation: typeof operation === 'string' ? operation : { op: operation.op, inputs } });
        }
        result.cursor = page.cursor;
      } else {
        var selected = await cf.loadInputs(config, true);
        result.seq = selected.seq;
        result.info = caps.resolve(config);
        result.manual = caps.preferences(config);
        result.observed = selected.state.observed;
        result.unconfirmed = selected.state.unconfirmed;
        result.route = policy.family(provider, config.apiType);
        result.modality = selected.metadata?.type || classifier.extractModelModality(model);
      }
    }
  } catch (error) {
    console.warn('[INPUTS] Model settings request failed', error.code || error.name);
    result.error = error.code ? 'Storage unavailable. Retry to save your changes.' : error.message;
  }
  wr.postWebviewMessage(ctx.webview, result, '[INPUTS]');
}
