// intentAnalyzer.js
// Analyzes goal text for user intent, complexity score, required tools, risks, and suggestions.
// Pure functions, traditional function declarations only.

import * as ps from './planStorage.js';

// ==========================================
// GOAL INTENT & RISK ANALYSIS
// ==========================================

function detectGenerationSubtype(lower) {
  if (ps.hasAnyKeyword(lower, ['component', 'react', 'vue', 'svelte', 'angular'])) return 'ui_component';
  if (ps.hasAnyKeyword(lower, ['api', 'endpoint', 'route', 'rest', 'graphql'])) return 'api';
  if (ps.hasAnyKeyword(lower, ['function', 'util', 'helper', 'library'])) return 'utility';
  if (ps.hasAnyKeyword(lower, ['class', 'model', 'entity', 'schema'])) return 'data_model';
  if (ps.hasAnyKeyword(lower, ['cli', 'command', 'script'])) return 'cli_tool';
  return 'general';
}

function detectRefactoringSubtype(lower) {
  if (ps.hasAnyKeyword(lower, ['rename', 'move'])) return 'rename';
  if (ps.hasAnyKeyword(lower, ['extract', 'inline'])) return 'extract';
  if (ps.hasAnyKeyword(lower, ['migrate', 'convert', 'upgrade'])) return 'migration';
  if (ps.hasAnyKeyword(lower, ['clean', 'simplify', 'remove dead'])) return 'cleanup';
  return 'general';
}

function detectIntent(goal) {
  var lower = (goal || '').toLowerCase();
  var intent = {
    type: 'general',
    subtype: null,
    isModification: false,
    isExploration: false,
    isExecution: false,
    confidence: 0.5,
    description: 'General task'
  };

  if (ps.hasAnyKeyword(lower, ['create', 'write', 'add', 'implement', 'build', 'generate', 'new ', 'scaffold', 'make'])) {
    intent.type = 'code_generation';
    intent.subtype = detectGenerationSubtype(lower);
    intent.isModification = true;
    intent.confidence = 0.8;
    intent.description = 'Create new code or files';
  } else if (ps.hasAnyKeyword(lower, ['refactor', 'clean', 'restructure', 'reorganize', 'optimize', 'simplify', 'extract', 'rename', 'move', 'migrate'])) {
    intent.type = 'refactoring';
    intent.subtype = detectRefactoringSubtype(lower);
    intent.isModification = true;
    intent.confidence = 0.8;
    intent.description = 'Refactor existing code';
  } else if (ps.hasAnyKeyword(lower, ['debug', 'fix', 'bug', 'error', 'issue', 'not working', 'broken', 'crash', 'failed', 'unexpected'])) {
    intent.type = 'debugging';
    intent.isModification = true;
    intent.confidence = 0.9;
    intent.description = 'Diagnose and fix a bug';
  } else if (ps.hasAnyKeyword(lower, ['test', 'spec', 'unit test', 'integration test', 'e2e', 'coverage', 'assert'])) {
    intent.type = 'testing';
    intent.isModification = true;
    intent.confidence = 0.7;
    intent.description = 'Write or update tests';
  } else if (ps.hasAnyKeyword(lower, ['build', 'compile', 'deploy', 'publish', 'release', 'ci', 'cd'])) {
    intent.type = 'build';
    intent.isExecution = true;
    intent.confidence = 0.7;
    intent.description = 'Build or deploy the project';
  } else if (ps.hasAnyKeyword(lower, ['install', 'update ', 'upgrade', 'dependency', 'package', 'config', 'configure', 'setup'])) {
    intent.type = 'configuration';
    intent.isModification = true;
    intent.confidence = 0.7;
    intent.description = 'Configure or update dependencies';
  } else if (ps.hasAnyKeyword(lower, ['what is', 'how does', 'explain', 'show me', 'find', 'search', 'where is', 'tell me about', 'document'])) {
    intent.type = 'exploration';
    intent.isExploration = true;
    intent.confidence = 0.8;
    intent.description = 'Explore and explain the codebase';
  } else if (ps.hasAnyKeyword(lower, ['document', 'readme', 'comment', 'docstring', 'api doc', 'changelog'])) {
    intent.type = 'documentation';
    intent.isModification = true;
    intent.confidence = 0.7;
    intent.description = 'Write or update documentation';
  } else if (ps.hasAnyKeyword(lower, ['run ', 'execute', 'start ', 'stop ', 'restart', 'npm ', 'git '])) {
    intent.type = 'execution';
    intent.isExecution = true;
    intent.confidence = 0.7;
    intent.description = 'Execute a command or script';
  } else if (ps.hasAnyKeyword(lower, ['architecture', 'design', 'plan', 'diagram', 'schema', 'module'])) {
    intent.type = 'architecture';
    intent.isExploration = true;
    intent.confidence = 0.6;
    intent.description = 'Architecture analysis or design';
  }
  return intent;
}

function estimateComplexity(goal, intent) {
  var score = 0;
  var lower = (goal || '').toLowerCase();
  if (goal.length > 500) score += 3;
  else if (goal.length > 200) score += 2;
  else if (goal.length > 80) score += 1;
  if (intent.type === 'refactoring' || intent.type === 'debugging') score += 2;
  if (intent.type === 'code_generation') score += 1;
  if (intent.type === 'architecture') score += 2;
  if (ps.hasAnyKeyword(lower, ['all files', 'every', 'entire', 'multiple', 'many', 'project-wide'])) score += 2;
  if (ps.hasAnyKeyword(lower, ['refactor all', 'migrate', 'convert'])) score += 3;
  if (ps.hasAnyKeyword(lower, ['production', 'deploy', 'database', 'migration'])) score += 2;
  if (ps.hasAnyKeyword(lower, ['dangerous', 'irreversible', 'careful', 'backup'])) score += 2;

  var label = 'low';
  if (score >= 3) label = 'medium';
  if (score >= 6) label = 'high';
  if (score >= 10) label = 'very_high';
  return { score: score, label: label };
}

function identifyRequiredTools(intent, goal) {
  var tools = new Set();
  var lower = (goal || '').toLowerCase();
  switch (intent.type) {
    case 'code_generation':
    case 'documentation':
      tools.add('read_file'); tools.add('write_file'); tools.add('search_files');
      if (ps.hasAnyKeyword(lower, ['edit', 'update', 'modify', 'change'])) tools.add('edit_file');
      break;
    case 'refactoring':
      tools.add('read_file'); tools.add('read_file_lines'); tools.add('edit_file');
      tools.add('search_files'); tools.add('list_directory');
      break;
    case 'debugging':
      tools.add('read_file'); tools.add('read_file_lines'); tools.add('search_files');
      tools.add('run_terminal'); tools.add('edit_file'); tools.add('find_in_files');
      break;
    case 'testing':
      tools.add('read_file'); tools.add('write_file'); tools.add('run_terminal'); tools.add('search_files');
      break;
    case 'build':
    case 'execution':
      tools.add('run_terminal');
      break;
    case 'exploration':
    case 'architecture':
      tools.add('read_file'); tools.add('read_file_lines'); tools.add('list_directory');
      tools.add('search_files'); tools.add('find_in_files');
      break;
    case 'configuration':
      tools.add('read_file'); tools.add('edit_file'); tools.add('run_terminal'); tools.add('search_files');
      break;
    default:
      tools.add('read_file'); tools.add('read_file_lines'); tools.add('search_files');
      break;
  }
  return Array.from(tools);
}

function estimateIterations(intent, complexity) {
  var base = 3;
  switch (intent.type) {
    case 'code_generation': base = 4; break;
    case 'refactoring':     base = 5; break;
    case 'debugging':       base = 6; break;
    case 'testing':         base = 5; break;
    case 'exploration':     base = 2; break;
    case 'build':           base = 2; break;
    case 'architecture':    base = 4; break;
    case 'documentation':   base = 3; break;
    default:                base = 3; break;
  }
  if (complexity.label === 'medium') base += 3;
  if (complexity.label === 'high') base += 6;
  if (complexity.label === 'very_high') base += 12;
  return base;
}

function assessRisks(intent, goal, requiredTools) {
  var risks = [];
  var lower = (goal || '').toLowerCase();
  if (intent.isModification) risks.push({ level: 'medium', description: 'Modifies existing code — may need rollback capability' });
  if (intent.type === 'refactoring' || intent.type === 'debugging') risks.push({ level: 'high', description: 'Changes to working code — verify behavior after changes' });
  if (requiredTools.indexOf('run_terminal') !== -1) risks.push({ level: 'medium', description: 'Terminal execution may have side effects on the environment' });
  if (requiredTools.indexOf('delete_file') !== -1) risks.push({ level: 'high', description: 'File deletion is irreversible without checkpoint restore' });
  if (ps.hasAnyKeyword(lower, ['database', 'db ', 'migration'])) risks.push({ level: 'high', description: 'Database operations may cause data loss' });
  if (ps.hasAnyKeyword(lower, ['production', 'prod', 'deploy', 'live'])) risks.push({ level: 'critical', description: 'Production deployment — requires human approval' });
  return risks;
}

function generateSuggestions(intent, complexity) {
  var suggestions = [];
  if (complexity.label === 'high' || complexity.label === 'very_high') {
    suggestions.push('Consider breaking this task into smaller independent subtasks');
    suggestions.push('Use checkpoints before making irreversible changes');
  }
  if (intent.type === 'debugging') {
    suggestions.push('Reproduce the issue first before applying fixes');
    suggestions.push('Add logging before and after the suspected problem area');
  }
  if (intent.type === 'refactoring') {
    suggestions.push('Run existing tests before refactoring to ensure no regressions');
    suggestions.push('Refactor in small, verifiable steps');
  }
  return suggestions;
}

export function analyzeRequest(goal, context, workspace) {
  var intent = detectIntent(goal);
  var complexity = estimateComplexity(goal, intent);
  var requiredTools = identifyRequiredTools(intent, goal);
  var estimatedIterations = estimateIterations(intent, complexity);
  var risks = assessRisks(intent, goal, requiredTools);
  var suggestions = generateSuggestions(intent, complexity);

  return {
    goal: goal,
    intent: intent,
    complexity: complexity,
    requiredTools: requiredTools,
    estimatedIterations: estimatedIterations,
    risks: risks,
    suggestions: suggestions,
    needsConfirmation: complexity.label === 'high' || risks.length > 1,
    workspace: workspace,
    contextSummary: context ? context.summary : ''
  };
}
