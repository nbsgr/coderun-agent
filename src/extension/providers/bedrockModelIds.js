// Endpoint aliases from the Programmatic Access tables on the AWS model cards.
// Never synthesize access or change the ID used for inference.
var aliases = new Map([
  ['openai.gpt-oss-20b', 'openai.gpt-oss-20b-1:0'],
  ['openai.gpt-oss-120b', 'openai.gpt-oss-120b-1:0'],
  ['anthropic.claude-haiku-4-5', 'anthropic.claude-haiku-4-5-20251001-v1:0'],
  ['qwen.qwen3-coder-30b-a3b-instruct', 'qwen.qwen3-coder-30b-a3b-v1:0'],
  ['qwen.qwen3-coder-480b-a35b-instruct', 'qwen.qwen3-coder-480b-a35b-v1:0'],
  ['qwen.qwen3-32b', 'qwen.qwen3-32b-v1:0'],
  ['qwen.qwen3-235b-a22b-2507', 'qwen.qwen3-235b-a22b-2507-v1:0'],
  ['qwen.qwen3-next-80b-a3b-instruct', 'qwen.qwen3-next-80b-a3b'],
  ['qwen.qwen3-vl-235b-a22b-instruct', 'qwen.qwen3-vl-235b-a22b'],
  ['deepseek.v3.1', 'deepseek.v3-v1:0'],
  ['moonshotai.kimi-k2-thinking', 'moonshot.kimi-k2-thinking']
]);

var mantleOnly = new Set(['google.gemma-4-e2b', 'google.gemma-4-26b-a4b', 'google.gemma-4-31b', 'xai.grok-4.3']);
var profilePrefix = /^(global|us-gov|us|eu|apac|au|in|jp|ca)\./;

var profileModels = ['amazon.ergo-1.0', 'moonshotai.kimi-k3.1'];

export function requiresProfile(id) {
  return profileModels.includes(id);
}

// Probe only metadata, never infer account access from these documented profile IDs.
export function profileCandidates(region, saved) {
  var candidates = new Set();
  var selected = String(saved || '').replace(/^runtime\//, '');
  if (profilePrefix.test(selected)) candidates.add(selected);
  if (/^(us-(east|west)-[12]|ap-south-[12]|ap-southeast-2)$/.test(region)) {
    for (var id of profileModels) {
      if (region.startsWith('us-')) candidates.add('us.' + id);
      if (region.startsWith('ap-south-') && id === 'moonshotai.kimi-k3.1') candidates.add('in.' + id);
      candidates.add('global.' + id);
    }
  }
  return candidates;
}

export function isProfile(id) {
  return profilePrefix.test(id) || id.startsWith('arn:');
}

export function foundationId(id) {
  return id.replace(profilePrefix, '');
}

export function mantleFoundation(id, runtime) {
  if (runtime.has(id)) return id;
  if (aliases.has(id)) return aliases.get(id);
  if (mantleOnly.has(id)) return null;
  return id;
}

export function profileFoundation(profile) {
  var ids = new Set();
  for (var model of profile.models || []) {
    var foundation = model.modelArn?.split('foundation-model/')[1];
    if (foundation) ids.add(foundation);
  }
  if (ids.size > 1) return null;
  if (ids.size) return ids.values().next().value;
  var id = profile.inferenceProfileId;
  return profilePrefix.test(id) ? foundationId(id) : null;
}
