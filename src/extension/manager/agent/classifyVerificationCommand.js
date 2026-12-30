// Only recognize unambiguous checks. Never execute or expand shell input here.
var terminalNames = new Set(['run_terminal', 'run_terminal_command', 'run_command', 'terminal', 'bash', 'execute_command', 'check_terminal_state']);
var scriptKinds = new Map([
  ['lint', 'lint'], ['build', 'build'], ['check', 'check'], ['typecheck', 'types'],
  ['type-check', 'types'], ['test', 'test'], ['tests', 'test'], ['verify', 'check']
]);

export function isTerminal(name) {
  return terminalNames.has(name);
}

function tokenize(command) {
  if (!command || /[\r\n;|<>]|&&|[^\s]&|\$\(|\x60/.test(command)) return [];
  var input = command.trim().replace(/^&\s+/, '');
  if (input.includes('&')) return [];
  var words = input.match(/"[^"]*"|'[^']*'|[^\s'"]+/g) || [];
  if (words.join('') !== input.replace(/\s+/g, '') && words.join('').replace(/\s+/g, '') !== input.replace(/\s+/g, '')) return [];
  var parts = [];
  for (var word of words) parts.push(word.replace(/^(['"])(.*)\1$/, '$2'));
  if (parts[0] === 'env') parts.shift();
  while (/^[a-z_]\w*=/i.test(parts[0])) parts.shift();
  return parts;
}

export function classify(name, command) {
  if (['run_tests', 'test', 'verify'].includes(name)) return name === 'verify' ? 'check' : 'test';
  if (!isTerminal(name) || typeof command !== 'string') return '';
  var parts = tokenize(command);
  if (!parts.length || parts.includes('--help') || parts.includes('--version')) return '';
  var exe = parts.shift().split(/[\\/]/).pop().toLowerCase().replace(/\.(cmd|exe|ps1|bat)$/, '');
  if (exe === 'npx' || (['yarn', 'pnpm', 'npm'].includes(exe) && parts[0] === 'exec')) {
    if (exe !== 'npx') parts.shift();
    if (parts[0] === '--') parts.shift();
    exe = parts.shift();
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(exe)) {
    if (parts[0] === 'run' || parts[0] === 'run-script') parts.shift();
    else if (exe === 'npm' && !['test', 't'].includes(parts[0])) return '';
    if (exe === 'npm' && parts[0] === 't') return 'test';
    return scriptKinds.get(String(parts[0]).split(':')[0]) || '';
  }
  if (/^(?:python(?:\d+(?:\.\d+)?)?|py)$/.test(exe) && parts[0] === '-m') exe = parts[1];
  if (['pytest', 'unittest', 'jest', 'vitest', 'mocha'].includes(exe) ||
      (exe === 'node' && parts[0] === '--test') ||
      (['go', 'cargo', 'dotnet', 'mvn', 'gradle', 'gradlew', 'playwright'].includes(exe) && parts[0] === 'test')) return 'test';
  if (exe === 'tsc' && parts.includes('--noEmit')) return 'types';
  if (['eslint', 'stylelint', 'pylint'].includes(exe) && !parts.includes('--fix')) return 'lint';
  if (['go', 'cargo', 'dotnet', 'vite'].includes(exe) && parts[0] === 'build') return 'build';
  if (exe === 'cargo' && parts[0] === 'check') return 'check';
  return '';
}
