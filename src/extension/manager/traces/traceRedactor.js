// traceRedactor.js
// Redacts credentials/secrets from trace payloads and builds readable ASCII execution trees.
// Pure functions, traditional function declarations only.

// ==========================================
// SECRET REDACTION & ASCII TREE RENDERING
// ==========================================

function truncateText(str, maxLen) {
  if (!str) return '';
  str = String(str).replace(/[\r\n]+/g, ' ').trim();
  if (str.length <= maxLen) return str;
  return str.substring(0, maxLen - 3) + '...';
}

function formatToolArgsInline(args) {
  if (!args) return '';
  try {
    var keys = Object.keys(args);
    if (!keys.length) return '';
    var pairs = [];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var val = typeof args[k] === 'string' ? '"' + truncateText(args[k], 25) + '"' : String(args[k]);
      pairs.push(k + ': ' + val);
    }
    return pairs.join(', ');
  } catch (fmtErr) {
    console.debug('[EXECUTION TRACE] Args format skipped:', fmtErr ? fmtErr.message : fmtErr);
    return '';
  }
}

export function generateAsciiTree(trace) {
  if (!trace) return '';
  var lines = [];
  lines.push('Agent Run [' + trace.model + ' | ' + trace.status.toUpperCase() + ' | ' + (trace.durationMs / 1000).toFixed(1) + 's]');
  lines.push('│');
  lines.push('├── User Input');
  lines.push('│   └── "' + trace.user.query + '"');
  lines.push('│');

  for (var s = 0; s < trace.steps.length; s++) {
    var step = trace.steps[s];
    lines.push('├── LLM Call #' + step.stepIndex);
    lines.push('│   ├── Model: ' + (step.llmCall.model || trace.model));
    if (step.llmCall.thinking) lines.push('│   ├── Reasoning: "' + truncateText(step.llmCall.thinking, 90) + '"');
    if (step.llmCall.decision) lines.push('│   └── Decision: ' + truncateText(step.llmCall.decision, 90));
    lines.push('│');

    for (var t = 0; t < step.toolCalls.length; t++) {
      var tc = step.toolCalls[t];
      lines.push('├── Tool Call');
      lines.push('│   └── ' + tc.toolName + '(' + formatToolArgsInline(tc.input) + ')');
      lines.push('│');
      lines.push('├── Tool Result');
      lines.push('│   └── [' + (tc.success ? '✓' : '✗') + ' ' + tc.durationMs + 'ms]: ' + truncateText(tc.output || '', 90));
      lines.push('│');
    }
  }

  lines.push('└── Final Response');
  if (trace.finalResponse && trace.finalResponse.text) {
    lines.push('    └── "' + truncateText(trace.finalResponse.text, 100) + '"');
  } else {
    lines.push('    └── (Completed)');
  }
  return lines.join('\n');
}

export function redactSensitiveData(obj, seen) {
  if (typeof obj === 'function' || typeof obj === 'symbol') return undefined;
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') {
    return obj
      .replace(/ghp_[a-zA-Z0-9]{20,}/g, '[REDACTED_GITHUB_TOKEN]')
      .replace(/github_pat_[a-zA-Z0-9_]{20,}/g, '[REDACTED_GITHUB_PAT]')
      .replace(/sk-[a-zA-Z0-9]{20,}/g, '[REDACTED_OPENAI_KEY]')
      .replace(/AKIA[0-9A-Z]{16}/g, '[REDACTED_AWS_KEY]')
      .replace(/AIza[0-9A-Za-z-_]{35}/g, '[REDACTED_GOOGLE_KEY]')
      .replace(/ey[A-Za-z0-9-_=]{10,}\.ey[A-Za-z0-9-_=]{10,}\.?[A-Za-z0-9-_.+/=]*/g, '[REDACTED_JWT]')
      .replace(/(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:]+:[^@]+@/gi, '$1://[REDACTED]@')
      .replace(/(?:api[_-]?key|token|secret|password|bearer|auth|authorization|aws_secret_access_key)["'\s:=]+(["'][a-zA-Z0-9_\-\.]{8,}["']|[a-zA-Z0-9_\-\.]{12,})/gi, '[REDACTED]')
      .replace(/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC )?PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
  }
  if (typeof obj === 'object') {
    seen = seen || new WeakSet();
    if (seen.has(obj)) return '[Circular]';
    seen.add(obj);
  }
  if (Array.isArray(obj)) {
    var arr = [];
    for (var i = 0; i < obj.length; i++) {
      arr.push(redactSensitiveData(obj[i], seen));
    }
    // Only active ancestors form a cycle. Sibling references carry real data.
    seen.delete(obj);
    return arr;
  }
  if (typeof obj === 'object') {
    var out = {};
    for (var k of Object.keys(obj)) {
      if (k === '__proto__' || typeof obj[k] === 'function' || typeof obj[k] === 'symbol') continue;
      var lk = k.toLowerCase();
      var isTokenCount = (lk === 'tokens' || lk === 'totaltokens' || lk === 'prompttokens' || lk === 'completiontokens' || lk === 'systemprompttokens' || lk === 'inputtokens' || lk === 'outputtokens' || lk === 'prompt_tokens' || lk === 'completion_tokens' || lk === 'total_tokens');
      if (!isTokenCount && (lk === 'token' || lk === 'access_token' || lk === 'refresh_token' || lk === 'auth_token' || lk === 'api_token' || lk.includes('password') || lk.includes('apikey') || lk.includes('secret') || lk === 'authorization' || lk.includes('cookie') || lk.includes('database_url'))) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveData(obj[k], seen);
      }
    }
    seen.delete(obj);
    return out;
  }
  return obj;
}
