// ==========================================
// PUBLISH INDEPENDENT TRACE FROM A SEPARATE PROCESS
// ==========================================
import * as et from '../../src/extension/execution/executionTrace.js';

var [directory, session, id] = process.argv.slice(2);
et.startRun(session, id, id, {}, 'fixture', 'fixture');
et.finishRun(session, 'completed');
var result = await et.saveTraceToDisk(directory, session, { disableFallbackDirs: true });
if (!result) throw new Error('Trace publication failed');
