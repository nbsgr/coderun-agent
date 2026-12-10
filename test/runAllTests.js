// ==========================================
// AUTOMATED TEST SUITE RUNNER
// ==========================================

import * as fs from 'fs';
import * as pa from 'path';
import * as ur from 'url';
import * as te from './helpers/testEnv.js';
import * as tm from '../src/extension/tools/terminalManager.js';
import * as mm from '../src/extension/mcp/mcpManager.js';
import * as qm from '../src/extension/tools/questionManager.js';

import { runSecurityAndPathsTests } from './unit/securityAndPaths.test.js';
import { runDiffsAndCheckpointsTests } from './unit/diffsAndCheckpoints.test.js';
import { runPermissionsAndQuestionsTests } from './unit/permissionsAndQuestions.test.js';
import { runTerminalAndToolsTests } from './unit/terminalAndTools.test.js';
import { runKnowledgeAndContextTests } from './unit/knowledgeAndContext.test.js';
import { runExecutionAndPlanningTests } from './unit/executionAndPlanning.test.js';
import { runMcpAndBrowserTests } from './unit/mcpAndBrowser.test.js';
import { runSubagentTests } from './unit/subagents.test.js';
import { runProvidersAndModelsTests } from './unit/providersAndModels.test.js';
import { runVoiceAndMediaTests } from './unit/voiceAndMedia.test.js';
import { runUiAndShortcutsTests } from './unit/uiAndShortcuts.test.js';
import { runReloadParityAndFixesTests } from './unit/reloadParityAndFixes.test.js';
import { runToolOutcomeAndFormattingTests } from './unit/toolOutcomeAndFormatting.test.js';
import { runSeqMigrationAndIdsTests } from './unit/seqMigrationAndIds.test.js';
import { runBudgetAndCapabilitiesTests } from './unit/budgetAndCapabilities.test.js';
import { runCompactionV2EngineTests } from './unit/compactionV2Engine.test.js';
import { runStorageAdapterAndUiParityTests } from './unit/storageAdapterAndUiParity.test.js';
import { runChatDedupeAndHydrationTests } from './unit/chatDedupeAndHydration.test.js';
import { runPhase2WindowingAndDeltaSyncTests } from './unit/phase2WindowingAndDeltaSync.test.js';
import { runPhase3JsonlAndBlobsTests } from './unit/phase3JsonlAndBlobs.test.js';
import { runPhase4SlidingWindowTests } from './unit/phase4SlidingWindow.test.js';
import { runPhase5LongRunningContextTests } from './unit/phase5LongRunningContext.test.js';

var SUITES = [
  { name: 'securityAndPaths', run: runSecurityAndPathsTests },
  { name: 'diffsAndCheckpoints', run: runDiffsAndCheckpointsTests },
  { name: 'permissionsAndQuestions', run: runPermissionsAndQuestionsTests },
  { name: 'terminalAndTools', run: runTerminalAndToolsTests },
  { name: 'knowledgeAndContext', run: runKnowledgeAndContextTests },
  { name: 'executionAndPlanning', run: runExecutionAndPlanningTests },
  { name: 'mcpAndBrowser', run: runMcpAndBrowserTests },
  { name: 'subagents', run: runSubagentTests },
  { name: 'providersAndModels', run: runProvidersAndModelsTests },
  { name: 'voiceAndMedia', run: runVoiceAndMediaTests },
  { name: 'uiAndShortcuts', run: runUiAndShortcutsTests },
  { name: 'reloadParityAndFixes', run: runReloadParityAndFixesTests },
  { name: 'toolOutcomeAndFormatting', run: runToolOutcomeAndFormattingTests },
  { name: 'seqMigrationAndIds', run: runSeqMigrationAndIdsTests },
  { name: 'budgetAndCapabilities', run: runBudgetAndCapabilitiesTests },
  { name: 'compactionV2Engine', run: runCompactionV2EngineTests },
  { name: 'storageAdapterAndUiParity', run: runStorageAdapterAndUiParityTests },
  { name: 'chatDedupeAndHydration', run: runChatDedupeAndHydrationTests },
  { name: 'phase2WindowingAndDeltaSync', run: runPhase2WindowingAndDeltaSyncTests },
  { name: 'phase3JsonlAndBlobs', run: runPhase3JsonlAndBlobsTests },
  { name: 'phase4SlidingWindow', run: runPhase4SlidingWindowTests },
  { name: 'phase5LongRunningContext', run: runPhase5LongRunningContextTests }
];

function countSuiteTestGroups(suiteName) {
  try {
    var runnerDir = pa.dirname(ur.fileURLToPath(import.meta.url));
    var suitePath = pa.join(runnerDir, 'unit', suiteName + '.test.js');
    var src = fs.readFileSync(suitePath, 'utf8');
    var matches = src.match(/console\.log\([^)]*(?:Passed|test passed|tests passed)[^)]*\)/gi);
    return matches ? matches.length : 1;
  } catch (countErr) {
    console.debug('[TEST RUNNER] Group count fallback for ' + suiteName + ':', countErr ? countErr.message : countErr);
    return 1;
  }
}

function teardownRuntime() {
  try {
    tm.dispose();
  } catch (err) {
    console.debug('[TEST RUNNER] Terminal dispose:', err ? err.message : err);
  }
  try {
    mm.stopAllServers();
  } catch (err) {
    console.debug('[TEST RUNNER] MCP stop:', err ? err.message : err);
  }
  try {
    qm.cancelAllQuestions();
  } catch (err) {
    console.debug('[TEST RUNNER] Question cancel:', err ? err.message : err);
  }
}

async function runAllSuites() {
  console.log('================================================================');
  console.log('=== STARTING COMPLETE ADVERSARIAL REGRESSION TEST SUITE ===');
  console.log('================================================================\n');

  var filter = process.argv[2] ? String(process.argv[2]).trim().toLowerCase() : '';
  var ctx = te.createTestContext();
  var executed = 0;
  var totalGroups = 0;

  try {
    for (var i = 0; i < SUITES.length; i++) {
      var suite = SUITES[i];
      if (filter && suite.name.toLowerCase().indexOf(filter) === -1) {
        continue;
      }
      await suite.run(ctx);
      executed++;
      totalGroups += countSuiteTestGroups(suite.name);
    }
    console.log('\n================================================================');
    console.log('=== ALL ' + totalGroups + ' ADVERSARIAL TEST GROUPS PASSED CLEANLY (' + executed + ' suites) ===');
    console.log('================================================================\n');
  } finally {
    teardownRuntime();
    te.cleanupTestContext(ctx);
  }
}

runAllSuites().then(function onRunnerSuccess() {
  process.exit(0);
}).catch(function onRunnerFail(err) {
  console.error('Test suite failed:', err);
  process.exit(1);
});
