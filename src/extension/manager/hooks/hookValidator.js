// ==========================================
// PROJECT HOOK SCHEMA
// ==========================================
import * as cr from 'node:crypto';

export var events = ['beforeAgentStart', 'beforeAgentFinish', 'afterAgentFinish', 'onAgentError', 'onAgentCancel',
  'beforeFileCreate', 'afterFileCreate', 'beforeFileEdit', 'afterFileEdit', 'beforeFileDelete', 'afterFileDelete',
  'beforeToolCall', 'afterToolCall', 'onToolError', 'beforeSubagentStart', 'afterSubagentFinish', 'onSubagentError',
  'beforeActStart', 'afterActFinish'];
export var variables = ['file', 'fileName', 'fileDir', 'extension', 'workspace', 'relativeFile', 'toolName', 'sessionId', 'agentName', 'event', 'timestamp'];
export var internal = ['onPlanCreated', 'onPlanApproved'];
export var policies = ['ignore', 'warn', 'block', 'retry', 'ask'];

function strings(value) {
  if (!Array.isArray(value) || value.length > 64) throw new Error('Expected up to 64 arguments or patterns.');
  for (var item of value) {
    if (typeof item !== 'string' || item.length > 1024 || /[\0\r\n]/.test(item)) throw new Error('Invalid argument or pattern.');
  }
  return value;
}

export function validate(input) {
  var hook = { id: input.id, name: input.name, event: input.event, command: input.command,
    args: strings(input.args ?? []), include: strings(input.include ?? []), exclude: strings(input.exclude ?? []),
    timeoutMs: input.timeoutMs ?? 30000, onFailure: input.onFailure ?? 'warn', enabled: input.enabled ?? true };
  if (typeof hook.id !== 'string' || !/^[\w-]{1,80}$/.test(hook.id)) throw new Error('Invalid hook ID.');
  if (typeof hook.name !== 'string' || !hook.name.trim() || hook.name.length > 100 || /[\x00-\x1f]/.test(hook.name)) throw new Error('Invalid hook name.');
  if (!events.includes(hook.event) || !policies.includes(hook.onFailure)) throw new Error('Unknown event or failure policy. Use list_hook_events.');
  if (typeof hook.command !== 'string' || !/^[a-zA-Z0-9_.:/\\ -]{1,512}$/.test(hook.command) || !hook.command.trim()) throw new Error('Use an executable and separate arguments.');
  if (typeof hook.enabled !== 'boolean' || !Number.isInteger(hook.timeoutMs) || hook.timeoutMs < 100 || hook.timeoutMs > 600000) throw new Error('Use enabled true/false and timeoutMs between 100 and 600000.');
  if (input.scope && input.scope !== 'workspace') throw new Error('Only workspace hooks are supported.');
  // Keep workspace data out of shell and interpreter program text.
  var interpreter = /(?:^|[\\/])(cmd|powershell|pwsh|bash|sh|zsh|fish|wscript|cscript)(?:\.exe)?$/i.test(hook.command.trim());
  var previous = '';
  for (var arg of hook.args) {
    if (arg.includes('${') && (interpreter || /^(?:-e|-c|--eval|--print|-p|--command|\/c)$/i.test(previous))) throw new Error('Use a script file and separate data arguments for hook variables.');
    previous = arg;
    for (var match of arg.matchAll(/\$\{([^}]+)\}/g)) {
      if (!variables.includes(match[1])) throw new Error('Unknown hook variable ' + match[1]);
      if (['file','fileName','fileDir','relativeFile','extension'].includes(match[1]) && !/File|Tool/.test(hook.event)) throw new Error('File variables require file or tool events.');
    }
  }
  return hook;
}

export function fingerprint(root, hook) {
  return cr.createHash('sha256').update(JSON.stringify([root, hook])).digest('hex');
}
