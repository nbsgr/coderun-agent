// Accept a region or an official Bedrock URL. Rebuild the origin before sending credentials.
export function parseEndpoint(value) {
  var input = String(value || '').trim().toLowerCase();
  var region = input;
  var mantle = false;
  if (input.startsWith('https://')) {
    input = input.replace(/\/anthropic\/?$/, '/anthropic/v1');
    var match = /^https:\/\/bedrock-(runtime|mantle)\.([a-z0-9-]+)\.(amazonaws\.com|api\.aws)(?:\/(?:openai\/|anthropic\/)?v1(?:\/(?:models|chat\/completions|responses|messages))?)?\/?$/.exec(input);
    if (!match) return null;
    mantle = match[1] === 'mantle';
    if (match[3] !== (mantle ? 'api.aws' : 'amazonaws.com')) return null;
    region = match[2];
  }
  if (!/^[a-z]{2}(-[a-z]+)+-[0-9]+$/.test(region)) return null;
  var runtimeUrl = 'https://bedrock-runtime.' + region + '.amazonaws.com';
  var mantleUrl = 'https://bedrock-mantle.' + region + '.api.aws';
  return { region, mantle, runtimeUrl, mantleUrl, baseUrl: mantle ? mantleUrl : runtimeUrl };
}
