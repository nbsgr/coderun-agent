// interactiveDetector.js
// Detects interactive TTY commands, non-interactive batch flags, and interactive terminal prompts.
// Pure functions, traditional function declarations only.

// ==========================================
// INTERACTIVE COMMAND & PROMPT DETECTION
// ==========================================

var INTERACTIVE_PATTERNS = [
  /\(y\/n\)/i,
  /\[y\/n\]/i,
  /\[Y\/n\]/i,
  /\[y\/N\]/i,
  /are you sure/i,
  /continue\?/i,
  /press any key/i,
  /press enter/i,
  /password\s*:/i,
  /passphrase\s*:/i,
  /token\s*:/i,
  /select an option/i,
  /choice\s*:/i,
  /choose\s*\[/i,
  /\? \[.*\]/,
  /(?:enter|input|type|provide|what|which|how|confirm|specify|your)\b.*[:?]\s*$/i,
  /^[A-Za-z0-9 _()\/'"-]{1,64}:\s*$/,
  /^(?:>>>|\.\.\.|sqlite>|mysql>|psql.*>|In \[\d+\]:)\s*$/,
  /\?\s*$/,
  /\$\s*$/,
  /\(END\)\s*$/i,
  /HELP -- Press RETURN/i,
  /SUMMARY OF LESS COMMANDS/i,
  /\(press q to quit\)/i,
  /\.\.\.skipping\.\.\./i
];

var INTERACTIVE_COMMANDS = [
  'ssh', 'sftp', 'ftp', 'telnet',
  'python -i', 'python3 -i', 'node -i', 'irb',
  'mysql', 'psql', 'sqlite3', 'mongo', 'mongosh', 'redis-cli',
  'nano', 'vim', 'vi', 'emacs', 'less', 'more',
  'top', 'htop', 'glances',
  'powershell -noexit', 'cmd /k',
  'read-host', 'set /p ',
  'gh auth', 'git add -p', 'git rebase -i'
];

var BLOCKING_TTY_COMMANDS = [
  'nano', 'vim', 'vi', 'emacs', 'less', 'more',
  'top', 'htop', 'glances'
];

function isShellPromptLine(line) {
  if (!line) return false;
  var trimmed = line.trim();
  if (/^PS(\s+[a-zA-Z]:|\s+[\/~]|\s*>|>)/i.test(trimmed)) return true;
  if (/^[\w.-]+@[\w.-]+[:\s].*[$#]\s*$/i.test(trimmed)) return true;
  if (/^(bash|zsh|sh|cmd|pwsh|powershell)[-\d.]*[$#>]\s*$/i.test(trimmed)) return true;
  return false;
}

export function detectPrompt(output) {
  if (!output) return { interactive: false, promptDetected: false };
  var trimmed = String(output).trim();
  var lines = trimmed.split('\n');
  var lastLine = lines[lines.length - 1].trim();

  if (isShellPromptLine(lastLine)) {
    return { interactive: false, promptDetected: false };
  }

  var lastLines = lines.slice(-3).join('\n');
  for (var i = 0; i < INTERACTIVE_PATTERNS.length; i++) {
    var pat = INTERACTIVE_PATTERNS[i];
    if (pat.test(lastLine) || (i < 16 && pat.test(lastLines))) {
      return { interactive: true, promptDetected: true };
    }
  }
  return { interactive: false, promptDetected: false };
}

export function isBatchCommand(command) {
  var trimmed = (command || '').trim().toLowerCase();
  if (!trimmed) return false;
  if (trimmed.includes(' -y') || trimmed.includes(' --yes') || trimmed.includes(' -c ') ||
      trimmed.includes(' -command ') || trimmed.includes(' --non-interactive') ||
      trimmed.includes(' --batch') || trimmed.includes(' --template') || trimmed.includes(' -f ')) {
    return true;
  }
  return false;
}

export function hasExplicitStdinPromptConstruct(command) {
  var lower = (command || '').trim().toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('read-host') ||
    lower.includes('set /p ') ||
    lower.includes('input(') ||
    lower.includes('getpass(') ||
    lower.includes('readline.') ||
    lower.includes('process.stdin') ||
    lower.includes('inquirer')
  );
}

export function checkInteractiveCommand(command) {
  var trimmed = (command || '').trim().toLowerCase();
  if (!trimmed) return false;
  if (hasExplicitStdinPromptConstruct(trimmed)) {
    return true;
  }
  if (isBatchCommand(trimmed)) return false;
  var segments = trimmed.split(/[|;&]+/);
  for (var s = 0; s < segments.length; s++) {
    var seg = segments[s].trim();
    if (!seg) continue;
    var words = seg.split(/\s+/);
    var exe = words[0];
    var exeWithArg = words.length > 1 ? (words[0] + ' ' + words[1]) : '';
    for (var i = 0; i < INTERACTIVE_COMMANDS.length; i++) {
      var ic = INTERACTIVE_COMMANDS[i];
      if (exe === ic || exeWithArg === ic || seg === ic || seg.startsWith(ic + ' ')) {
        return true;
      }
    }
  }
  return false;
}

export function isBlockingTtyCommand(command) {
  var trimmed = (command || '').trim().toLowerCase();
  if (!trimmed) return false;
  var words = trimmed.split(/\s+/);
  var exe = words[0];
  for (var i = 0; i < BLOCKING_TTY_COMMANDS.length; i++) {
    if (exe === BLOCKING_TTY_COMMANDS[i]) return true;
  }
  return false;
}

export function isInteractiveCommand(command) {
  return checkInteractiveCommand(command);
}

export function isPrompt(output) {
  return detectPrompt(output).interactive;
}
