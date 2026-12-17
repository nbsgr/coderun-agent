// ==========================================
// TRACE LEGACY URL CALLERS DURING EXTENSION DEVELOPMENT
// ==========================================
// Node's default warning omits the call site shared by all installed extensions.
// Observe only the relevant stack frames. Do not alter process flags or URL behavior.
export function watchUrlDeprecations(context) {
  if (process.traceDeprecation || process.traceWarnings) return;
  function reportUrlCaller(warning) {
    if (warning.code !== 'DEP0169' || typeof warning.stack !== 'string') return;
    var frames = [];
    for (var line of warning.stack.split('\n')) {
      if (line.trimStart().startsWith('at ')) frames.push(line);
    }
    if (frames.length) console.warn('[CODERUN DEV] DEP0169 shared host call stack\n' + frames.join('\n'));
  }
  function stopWatching() {
    process.off('warning', reportUrlCaller);
  }
  process.on('warning', reportUrlCaller);
  context.subscriptions.push({ dispose: stopWatching });
}
