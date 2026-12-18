// ==========================================
// MCP AND BROWSER AUTOMATION TESTS
// ==========================================

import * as assert from 'assert';
import * as http from 'http';
import * as path from 'path';
import * as fs from 'fs';
import * as toolRegistry from '../../src/extension/tools/toolRegistry.js';
import * as approvalSystem from '../../src/extension/tools/approvalSystem.js';
import { createMcpClient } from '../../src/extension/mcp/mcpClient.js';
import * as mcpManager from '../../src/extension/mcp/mcpManager.js';
import * as mcpConn112 from '../../src/extension/manager/mcp/mcpConnectionService.js';
import * as mcpToolsReg112 from '../../src/extension/manager/mcp/mcpToolsRegistry.js';
import * as mrr112 from '../../src/extension/manager/media/mediaResultRewriter.js';
import * as mus112 from '../../src/UI/manager/media/mediaUriSanitizer.js';
import * as voh112 from '../../src/extension/manager/agent/visualObservationHelper.js';
import * as tcr114 from '../../src/UI/manager/tools/toolCardRenderer.js';
import { ensureToolsRegistered } from '../helpers/testEnv.js';
import { readContractSource } from '../helpers/sourceContract.js';

import * as vscodeBrowserMgr from '../../src/extension/manager/vscodeBrowserToolsManager.js';
import { getVscodeBrowserToolDefinitions, getVscodeBrowserToolAliases } from '../../src/extension/tools/vscodeBrowserToolsDefinitions.js';
import * as cdpBrowserMgr91 from '../../src/extension/manager/cdpBrowserManager.js';
import { ensureBrowserSettingsOnInstall } from '../../src/extension/manager/browserSettingsSetup.js';
import * as vscode91 from 'vscode';

export async function runMcpAndBrowserTests(ctx) {
  var testDir = ctx.testDir;
  var wsRoot = ctx.wsRoot;
  ensureToolsRegistered();
  // 44. MCP Protocol Handshake, Dynamic Registration & Permissions
  console.log('--- TEST 44: MCP Protocol Handshake, Dynamic Registration & Permissions ---');
  var mcpScratchDir = path.join(ctx.testDir, 'mcp');
  if (!fs.existsSync(mcpScratchDir)) {
    fs.mkdirSync(mcpScratchDir, { recursive: true });
  }
  var mockServerFile = path.join(mcpScratchDir, 'server.cjs');
  var mockServerContent = [
    "const readline = require('readline');",
    "const rl = readline.createInterface({ input: process.stdin, terminal: false });",
    "rl.on('line', function handleLine(line) {",
    "  const str = line.trim();",
    "  if (!str) return;",
    "  try {",
    "    const msg = JSON.parse(str);",
    "    if (msg.method === 'initialize') {",
    "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'adv-mcp', version: '1.0' } } }) + '\\n');",
    "    } else if (msg.method === 'tools/list') {",
    "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'adv_echo', description: 'Echo tool', inputSchema: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] } }] } }) + '\\n');",
    "    } else if (msg.method === 'tools/call') {",
    "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'Echo: ' + (msg.params.arguments.msg || '') }] } }) + '\\n');",
    "    }",
    "  } catch (_) {}",
    "});"
  ].join('\n');
  fs.writeFileSync(mockServerFile, mockServerContent, 'utf8');

  var testMcpClient = createMcpClient({
    name: 'adv-mcp',
    transport: 'stdio',
    command: 'node',
    args: [mockServerFile]
  });
  var mcpInit = await testMcpClient.start();
  assert.ok(mcpInit, 'MCP client initialized');
  var mcpTools = await testMcpClient.listTools();
  assert.strictEqual(mcpTools.tools.length, 1, 'Discovered 1 MCP tool');
  var mcpCall = await testMcpClient.callTool('adv_echo', { msg: 'hello' });
  assert.ok(mcpCall.content[0].text.includes('Echo: hello'), 'MCP tool call returned expected echo output');
  testMcpClient.stop();

  var addMcpRes = await mcpManager.addServer({
    id: 'adv_test_srv',
    name: 'adv_test_srv',
    transport: 'stdio',
    command: 'node',
    args: [mockServerFile],
    enabled: true,
    alwaysAllow: false
  });
  assert.ok(addMcpRes && addMcpRes.result && addMcpRes.result.success, 'MCP server added via mcpManager');
  var mcpToolName = 'mcp__adv_test_srv__adv_echo';
  assert.strictEqual(toolRegistry.has(mcpToolName), true, 'Tool registered in toolRegistry');
  assert.strictEqual(approvalSystem.requiresApproval(mcpToolName, { msg: 'hi' }), true, 'MCP tool requires human approval by default');

  var mcpGen = toolRegistry.execute(mcpToolName, { msg: 'test' }, { sessionId: 'test_mcp_sess' });
  var mcpAct = await mcpGen.next();
  assert.strictEqual(mcpAct.value.type, 'action', 'Yields action event');
  var mcpRes = await mcpGen.next();
  assert.strictEqual(mcpRes.value.type, 'tool_result', 'Yields tool_result event');
  assert.ok(mcpRes.value.content.includes('Echo: test'), 'Result contains tool output');

  await mcpManager.removeServer('adv_test_srv');
  assert.strictEqual(toolRegistry.has(mcpToolName), false, 'Tool unregistered after server removal');
  console.log('✓ Vector 44 Passed: MCP client handshake, tool discovery, dynamic registration, permissions, and execution verified.');


  // 49. End-to-End MCP Flow, Tool Aliases & Dedicated Sandbox Tool
  console.log('--- TEST 49: End-to-End MCP Flow, Tool Aliases & Dedicated Sandbox Tool ---');

  // 1. Dedicated sandbox tool status
  var sbStatusGen = toolRegistry.execute('sandbox', { action: 'status' }, { workspace: wsRoot });
  var sbStatusRes = null;
  for await (var sev of sbStatusGen) {
    if (sev.type === 'tool_result') {
      sbStatusRes = sev;
    }
  }
  assert.ok(sbStatusRes, 'Sandbox tool returned result');
  assert.strictEqual(sbStatusRes.success, true, 'Sandbox status action succeeded');
  assert.ok(sbStatusRes.sandbox_path.includes('.coderun'), 'Sandbox path points to .coderun/sandbox');

  // 2. Dedicated sandbox tool list and clean
  var sbListGen = toolRegistry.execute('sandbox', { action: 'list' }, { workspace: wsRoot });
  var sbListRes = null;
  for await (var lev of sbListGen) {
    if (lev.type === 'tool_result') {
      sbListRes = lev;
    }
  }
  assert.ok(sbListRes, 'Sandbox list returned result');
  assert.strictEqual(sbListRes.success, true, 'Sandbox list action succeeded');
  assert.ok(Array.isArray(sbListRes.items), 'Sandbox list items is an array');

  // 3. Dedicated sandbox tool security rejection on traversal
  var sbEscapeGen = toolRegistry.execute('sandbox', { action: 'list', subpath: '../../Windows' }, { workspace: wsRoot });
  var sbEscapeRes = null;
  for await (var eev of sbEscapeGen) {
    if (eev.type === 'tool_result') {
      sbEscapeRes = eev;
    }
  }
  assert.ok(sbEscapeRes, 'Sandbox escape returned result');
  assert.strictEqual(sbEscapeRes.success, false, 'Sandbox path traversal rejected');

  // 4. MCP Context and Tool Aliases
  var mcpPromptCtx = mcpManager.getMcpPromptContext();
  assert.strictEqual(typeof mcpPromptCtx, 'string', 'getMcpPromptContext returns string');

  // Verify MCP descriptor registration preserves raw alias in toolRegistry
  var mockMcpClient = {
    listTools: async function mockListTools() {
      return {
        tools: [
          {
            name: 'puppeteer_navigate',
            description: 'Navigate to URL',
            inputSchema: { properties: { url: { type: 'string' } }, required: ['url'] }
          }
        ]
      };
    }
  };

  await mcpManager.registerServerTools(mockMcpClient, {
    id: 'test_puppeteer',
    name: 'Test Puppeteer',
    alwaysAllow: true
  });

  // Both namespaced name and raw alias must resolve in toolRegistry
  var resolvedNamespaced = toolRegistry.resolveAlias('mcp__test_puppeteer__puppeteer_navigate');
  var resolvedRaw = toolRegistry.resolveAlias('puppeteer_navigate');
  assert.strictEqual(resolvedNamespaced, 'mcp__test_puppeteer__puppeteer_navigate', 'Resolves namespaced MCP tool name');
  assert.strictEqual(resolvedRaw, 'mcp__test_puppeteer__puppeteer_navigate', 'Resolves raw un-prefixed alias to MCP tool');

  // Clean up test server
  toolRegistry.unregisterMcpServer('test_puppeteer');

  // 5. Memory Graph MCP Registration & Alias Resolution
  var mockMemoryClient = {
    listTools: async function mockListMemoryTools() {
      return {
        tools: [
          {
            name: 'create_entities',
            description: 'Create multiple new entities in the knowledge graph',
            inputSchema: { properties: { entities: { type: 'array' } }, required: ['entities'] }
          },
          {
            name: 'search_nodes',
            description: 'Search for nodes in the knowledge graph based on query',
            inputSchema: { properties: { query: { type: 'string' } }, required: ['query'] }
          }
        ]
      };
    }
  };

  await mcpManager.registerServerTools(mockMemoryClient, {
    id: 'memory',
    name: 'Memory Graph',
    alwaysAllow: true
  });

  var resolvedMemNamespaced = toolRegistry.resolveAlias('mcp__memory__create_entities');
  var resolvedMemRaw = toolRegistry.resolveAlias('create_entities');
  var resolvedMemSearch = toolRegistry.resolveAlias('search_nodes');
  assert.strictEqual(resolvedMemNamespaced, 'mcp__memory__create_entities', 'Resolves namespaced memory tool');
  assert.strictEqual(resolvedMemRaw, 'mcp__memory__create_entities', 'Resolves raw alias for create_entities');
  assert.strictEqual(resolvedMemSearch, 'mcp__memory__search_nodes', 'Resolves raw alias for search_nodes');

  // Clean up test memory server
  toolRegistry.unregisterMcpServer('memory');

  console.log('✓ Vector 49 Passed: Dedicated sandbox tool, MCP prompt context, Puppeteer & Memory Graph alias resolution verified.');


  // --- TEST 80: Pure JavaScript Python MCP Manager & Environment Isolation ---
  console.log('\n--- TEST 80: Pure JavaScript Python MCP Manager & Environment Isolation ---');

  var pythonMcpManager = await import('../../src/extension/mcp/pythonMcpManager.js');
  var pythonMcpTemplate = await import('../../src/extension/mcp/pythonMcpTemplate.js');

  // 1. Verify command detection
  assert.strictEqual(pythonMcpManager.isPythonCommand('python'), true, 'Detects python command');
  assert.strictEqual(pythonMcpManager.isPythonCommand('python3'), true, 'Detects python3 command');
  assert.strictEqual(pythonMcpManager.isPythonCommand('py'), true, 'Detects py command');
  assert.strictEqual(pythonMcpManager.isPythonCommand('uvx'), true, 'Detects uvx command');
  assert.strictEqual(pythonMcpManager.isPythonCommand('C:\\Python313\\python.exe'), true, 'Detects absolute python.exe');
  assert.strictEqual(pythonMcpManager.isPythonCommand('server.py'), true, 'Detects .py script');
  assert.strictEqual(pythonMcpManager.isPythonCommand('node'), false, 'Rejects node');
  assert.strictEqual(pythonMcpManager.isPythonCommand('npx'), false, 'Rejects npx');

  // 2. Verify isolated CodeRun environment path
  var pyEnvDir = pythonMcpManager.getCodeRunPythonEnvDir();
  assert.ok(pyEnvDir.includes('.coderun'), 'Isolated python-env is inside .coderun directory');
  assert.ok(pyEnvDir.includes('python-env'), 'Directory named python-env');

  var venvPy = pythonMcpManager.getVenvPythonPath(pyEnvDir);
  assert.ok(venvPy.includes('python'), 'Venv python path resolves executable');

  // 3. Verify package name extraction
  assert.strictEqual(pythonMcpManager.extractPackageName(['-u', '-m', 'mcp_server_sqlite']), 'mcp_server_sqlite', 'Extracts -m module name');
  assert.strictEqual(pythonMcpManager.extractPackageName(['mcp-server-git', '--repo', '.']), 'mcp-server-git', 'Extracts mcp-server package name');
  assert.strictEqual(pythonMcpManager.extractPackageName(['-u', 'server.py']), null, 'Returns null for plain script');

  // 4. Verify preparePythonSpawn builds unbuffered environment
  var mockPyConfig = {
    command: 'python',
    args: ['server.py'],
    env: { CUSTOM_VAR: 'hello' }
  };
  var pySpawnRes = await pythonMcpManager.preparePythonSpawn(mockPyConfig, testDir);
  assert.ok(pySpawnRes, 'preparePythonSpawn returns config');
  assert.strictEqual(pySpawnRes.env.PYTHONUNBUFFERED, '1', 'Automatically injects PYTHONUNBUFFERED=1');
  assert.strictEqual(pySpawnRes.env.PYTHONIOENCODING, 'utf-8', 'Automatically injects UTF-8 encoding');
  assert.strictEqual(pySpawnRes.env.CUSTOM_VAR, 'hello', 'Preserves custom env vars');
  assert.ok(pySpawnRes.args.includes('-u'), 'Automatically adds -u unbuffered flag to python args');
  assert.strictEqual(pySpawnRes.cwd, testDir, 'Applies workspace directory as cwd');

  // 5. Verify UI template card and SVG asset
  var pyCardHtml = pythonMcpTemplate.getPythonTemplateCardHtml();
  assert.ok(pyCardHtml.includes('data-template="python"'), 'Template card has data-template="python"');
  assert.ok(pyCardHtml.includes('cr-mcp-template-name">Python<'), 'Template card displays Python label');
  var pySvg = pythonMcpTemplate.getPythonSvgIcon();
  assert.ok(pySvg.includes('#387eb8'), 'SVG includes Python blue brand color');
  assert.ok(pySvg.includes('#ffe052'), 'SVG includes Python yellow brand color');

  // 6. Verify missing module tip generator
  var sampleStderr = 'C:\\Users\\ganes\\AppData\\Local\\Programs\\Python\\Python313\\python.exe: No module named mcp_server_computer_use';
  var tip = pythonMcpManager.formatPythonMissingModuleTip(sampleStderr);
  assert.ok(tip.includes('pip install mcp-server-computer-use'), 'Tip provides exact pip install command');
  assert.ok(tip.includes('uvx mcp-server-computer-use'), 'Tip provides uvx alternative');
  assert.ok(tip.includes('-u server.py'), 'Tip mentions local script alternative');
  assert.strictEqual(pythonMcpManager.formatPythonMissingModuleTip('some generic syntax error'), '', 'Returns empty string if no missing module');

  // 7. Verify multi-runtime template configurations (getMcpTemplateConfig)
  var ghPy = pythonMcpTemplate.getMcpTemplateConfig('github', 'python');
  assert.strictEqual(ghPy.command, 'uvx', 'GitHub under Python runtime uses uvx');
  assert.strictEqual(ghPy.args, 'mcp-server-github', 'GitHub under Python runtime specifies mcp-server-github package');
  assert.strictEqual(ghPy.env.GITHUB_PERSONAL_ACCESS_TOKEN, 'your_token_here', 'GitHub env var preserved');

  var ghNode = pythonMcpTemplate.getMcpTemplateConfig('github', 'node');
  assert.strictEqual(ghNode.command, 'npx', 'GitHub under Node.js runtime uses npx');
  assert.strictEqual(ghNode.args, '-y @modelcontextprotocol/server-github', 'GitHub under Node.js specifies npm package');

  var pgPy = pythonMcpTemplate.getMcpTemplateConfig('postgres', 'python');
  assert.strictEqual(pgPy.command, 'python', 'Postgres under Python runtime uses python');
  assert.ok(pgPy.args.includes('-u -m mcp_server_postgres'), 'Postgres under Python uses -u -m module invocation');

  var customPy = pythonMcpTemplate.getMcpTemplateConfig('custom', 'python');
  assert.strictEqual(customPy.command, 'python', 'Custom under Python runtime uses python');
  assert.strictEqual(customPy.args, '-u server.py', 'Custom under Python runtime pre-fills -u server.py');

  var customNode = pythonMcpTemplate.getMcpTemplateConfig('custom', 'node');
  assert.strictEqual(customNode.command, 'npx', 'Custom under Node.js runtime uses npx');

  console.log('✓ Vector 80 Passed: Pure JavaScript Python MCP Manager, environment isolation, unbuffered stdio, and multi-runtime template assets verified.');


  // --- TEST 89: VS Code Integrated Browser Tools Contract, Schemas & Coexistence with Puppeteer ---
  console.log('\n--- TEST 89: VS Code Integrated Browser Tools Contract, Schemas & Coexistence with Puppeteer ---');


  var bDefs = getVscodeBrowserToolDefinitions();
  assert.ok(Array.isArray(bDefs) && bDefs.length >= 10, 'Expected at least 10 VS Code browser tool definitions');

  var expectedTools = [
    'listBrowserPages', 'openBrowserPage', 'navigatePage', 'readPage', 'screenshotPage',
    'clickElement', 'typeInPage', 'hoverElement', 'dragElement',
    'handleDialog', 'runPlaywrightCode'
  ];

  for (var ti = 0; ti < expectedTools.length; ti++) {
    var tName = expectedTools[ti];
    var found = toolRegistry.get(tName);
    assert.ok(found, 'Tool ' + tName + ' must be registered in unified toolRegistry');
    assert.strictEqual(typeof found.handler, 'function', 'Tool ' + tName + ' must have a generator handler');
    assert.strictEqual(found.metadata.category, 'browser', 'Tool ' + tName + ' must belong to browser category');
  }

  // Test Aliases Resolution & Execution
  var bAliases = getVscodeBrowserToolAliases();
  for (var aKey in bAliases) {
    var targetCanonical = bAliases[aKey];
    var resolved = toolRegistry.resolveAlias(aKey);
    assert.strictEqual(resolved, targetCanonical, 'Alias ' + aKey + ' must resolve to ' + targetCanonical);
  }
  var aliasExecGen = toolRegistry.execute('open_browser_page', { url: 'https://example.com' }, { workspace: '.' });
  var aliasFirstStep = await aliasExecGen.next();
  assert.ok(aliasFirstStep.value && aliasFirstStep.value.type === 'action', 'Executing snake_case browser alias must invoke the handler instead of failing hidden-tool validation');

  // Coexistence test: Puppeteer MCP tools and VS Code integrated browser tools coexist seamlessly
  assert.ok(toolRegistry.get('openBrowserPage'), 'openBrowserPage exists');
  assert.ok(toolRegistry.get('readPage'), 'readPage exists');
  assert.ok(toolRegistry.get('screenshotPage'), 'screenshotPage exists');

  // Native mode must not pretend an empty or inaccessible shared page was read successfully
  async function readWithoutNativeBrowserTool89() {
    await vscodeBrowserMgr.readPageContent(false, 10);
  }
  await assert.rejects(readWithoutNativeBrowserTool89, /VS Code integrated browser tool "readPage" is unavailable/);

  console.log('✓ Vector 89 Passed: VS Code integrated browser tools contract, schemas, alias mapping & Puppeteer coexistence verified.');


  // --- TEST 91: Single-Layer Browser Permissions, CDP Backend Routing & First-Install Settings Setup ---
  console.log('\n--- TEST 91: Single-Layer Browser Permissions, CDP Backend Routing & First-Install Settings Setup ---');


  assert.strictEqual(
    mcpManager.buildBrowserInstallCommand('C:\\Users\\Jane Doe\\AppData\\Local\\CodeRun Browser', 'win32'),
    'npx.cmd @puppeteer/browsers install chrome@stable --path "C:\\Users\\Jane Doe\\AppData\\Local\\CodeRun Browser"',
    'Windows browser install command quotes paths containing spaces'
  );
  assert.strictEqual(
    mcpManager.buildBrowserInstallCommand("/Users/Jane Doe/CodeRun's Browser", 'darwin'),
    "npx @puppeteer/browsers install chrome@stable --path '/Users/Jane Doe/CodeRun'\\''s Browser'",
    'POSIX browser install command safely quotes paths containing spaces and apostrophes'
  );

  // 1. Layer 1 permission gating: mutating/navigation/open browser tools require Layer 1 approval, read-only tools do not
  var layer1Required = ['openBrowserPage', 'navigatePage', 'clickElement', 'typeInPage', 'dragElement', 'handleDialog', 'runPlaywrightCode'];
  for (var l1i = 0; l1i < layer1Required.length; l1i++) {
    var bTool = layer1Required[l1i];
    assert.strictEqual(approvalSystem.requiresApproval(bTool, {}, { confirmDangerous: true }), true, bTool + ' requires Layer 1 approval when confirmDangerous is true');
    assert.strictEqual(approvalSystem.requiresApproval(bTool, {}, { confirmDangerous: false }), false, bTool + ' skips Layer 1 approval when confirmDangerous is false');
  }
  var layer1ReadOnly = ['listBrowserPages', 'readPage', 'screenshotPage', 'hoverElement'];
  for (var l1r = 0; l1r < layer1ReadOnly.length; l1r++) {
    assert.strictEqual(approvalSystem.requiresApproval(layer1ReadOnly[l1r], {}, { confirmDangerous: true }), false, layer1ReadOnly[l1r] + ' is exempt from Layer 1 prompt');
  }

  // 2. CDP backend helpers & no hardcoded external URLs
  assert.strictEqual(cdpBrowserMgr91.isAllowedBrowserUrl('file:///D:/c-ruuuuu/demo/browser-demo.html'), true, 'file:// URLs must be allowed by CDP manager');
  assert.strictEqual(cdpBrowserMgr91.isAllowedBrowserUrl('http://localhost:3000'), true, 'http:// URLs must be allowed');
  assert.strictEqual(cdpBrowserMgr91.isAllowedBrowserUrl('https://example.com'), true, 'https:// URLs must be allowed');
  assert.strictEqual(cdpBrowserMgr91.isAllowedBrowserUrl('about:blank'), true, 'about:blank must be allowed');
  assert.strictEqual(cdpBrowserMgr91.isAllowedBrowserUrl('javascript:alert(1)'), false, 'javascript: URLs must be rejected');
  assert.ok(cdpBrowserMgr91.buildElementResolutionExpression('#submit', 'elem_2').indexOf('data-coderun-ref') !== -1, 'Element resolver supports data-coderun-ref');
  assert.strictEqual(typeof vscodeBrowserMgr.dispose, 'function', 'vscodeBrowserToolsManager exposes dispose()');

  var browserMgrSrc91 = readContractSource('src/extension/manager/browser');
  assert.strictEqual(browserMgrSrc91.indexOf('newerp.kluniversity.in'), -1, 'Hardcoded university URL must be removed from manager/browser modules');

  // 3. Native VS Code browser tools are the default and must not silently degrade to HTTP/CDP
  var nativeCalls91 = [];
  var originalLmTools91 = vscode91.lm.tools;
  var originalInvokeLmTool91 = vscode91.lm.invokeTool;
  var originalBrowserCommand91 = vscode91.commands.executeCommand;
  var browserCommandCalls91 = [];
  var screenshotBytes91 = Buffer.from('mock native jpeg screenshot');
  var screenshotBase64_91 = screenshotBytes91.toString('base64');
  var screenshotResult91 = {
    content: [
      { mimeType: 'image/jpeg', data: screenshotBase64_91 }
    ]
  };
  var omitReadPageId91 = false;
  var navigationResult91 = 'Page Title: Updated Browser Page\nURL: http://localhost:8899/updated\nPage ID: native-updated-91\nSnapshot: Updated page content.';
  function recordBrowserCommand91(name, argument) {
    browserCommandCalls91.push({ name: name, argument: argument });
    return Promise.resolve();
  }
  vscode91.commands.executeCommand = recordBrowserCommand91;
  vscode91.lm.tools = [
    { name: 'open_browser_page' },
    { name: 'read_page' },
    { name: 'screenshot_page' },
    { name: 'navigate_page' },
    { name: 'click_element' },
    { name: 'type_in_page' },
    { name: 'hover_element' },
    { name: 'drag_element' }
  ];
  async function invokeBrowserTool91(name, options) {
    nativeCalls91.push({ name: name, options: options });
    if (name === 'open_browser_page') {
      if (options && options.input && options.input.url === 'https://fail.example.test/') {
        throw new Error('Failed to open tab');
      }
      return 'Page Title: Browser Tool Demo\nURL: http://localhost:8899/\nPage ID: native-demo-91';
    }
    if (name === 'read_page') {
      var readPageResult = 'Page Title: Browser Tool Demo\nURL: http://localhost:8899/\nClicks: 0';
      if (omitReadPageId91 || (options && options.input && options.input.pageId)) {
        return readPageResult;
      }
      return readPageResult + '\nPage ID: native-demo-91';
    }
    if (name === 'screenshot_page') {
      return screenshotResult91;
    }
    if (name === 'navigate_page') {
      return navigationResult91;
    }
    if (name === 'click_element') {
      if (options && options.input && options.input.selector === '#missing') {
        return 'locator.click: Timeout 10000ms exceeded';
      }
      return 'Clicked the requested element.';
    }
    if (name === 'type_in_page') {
      if (options && options.input && options.input.selector === '#missing-input') {
        return 'locator.fill: Timeout 10000ms exceeded';
      }
      return 'Typed into the requested element.';
    }
    if (name === 'hover_element') {
      return 'Hovered the requested element.';
    }
    if (name === 'drag_element') {
      return 'Dragged to target element.';
    }
    throw new Error('Unexpected mocked browser tool: ' + name);
  }
  vscode91.lm.invokeTool = invokeBrowserTool91;

  await vscodeBrowserMgr.dispose();
  var nativePage91 = await vscodeBrowserMgr.openPage('http://localhost:8899/', false);
  assert.strictEqual(nativePage91.backend, 'vscodeLm', 'Default backend is the integrated VS Code browser');
  assert.strictEqual(nativePage91.pageId, 'native-demo-91', 'Native open resolves the shared page ID');
  assert.strictEqual(nativeCalls91[0].name, 'open_browser_page', 'Default backend invokes VS Code integrated browser tools');
  assert.strictEqual(nativeCalls91[0].options.input.url, 'http://localhost:8899/', 'Native open receives the requested URL');
  assert.strictEqual(browserCommandCalls91.length, 0, 'Native backend must not open a separate preview tab');

  var nativePageRepeat91 = await vscodeBrowserMgr.openPage('http://localhost:8899', false);
  assert.strictEqual(nativePageRepeat91.pageId, 'native-demo-91', 'Trailing-slash variants reuse the active page');
  assert.strictEqual(nativeCalls91.length, 1, 'Equivalent URL open does not discard the page ID or reopen the page');

  var nativeRead91 = await vscodeBrowserMgr.readPageContent(null, true, 10);
  assert.strictEqual(nativeRead91.backend, 'vscodeLm', 'Page reads report the integrated VS Code backend');
  assert.ok(nativeRead91.bodyText.includes('Clicks: 0'), 'Native read returns the live page content');
  assert.strictEqual(nativeCalls91[1].name, 'read_page', 'Read uses the VS Code browser tool');
  assert.strictEqual(nativeRead91.pageId, 'native-demo-91', 'Read reuses the known page ID when the response omits it');

  var nativeReadWithId91 = await vscodeBrowserMgr.readPageContent('native-demo-91', true, 10);
  assert.strictEqual(nativeReadWithId91.pageId, 'native-demo-91', 'Read retains an explicitly requested page ID when omitted by VS Code');

  var screenshot91 = await vscodeBrowserMgr.captureScreenshot(true, 'native-demo-91', 'native_screenshot_91');
  assert.ok(fs.existsSync(screenshot91.filePath), 'Native screenshot image data is saved as a local media file');
  assert.strictEqual(path.extname(screenshot91.filePath), '.jpg', 'Native JPEG screenshot uses a JPEG file extension');
  assert.deepStrictEqual(fs.readFileSync(screenshot91.filePath), screenshotBytes91, 'Native screenshot bytes are preserved');
  assert.ok(screenshot91.message.indexOf(screenshotBase64_91) === -1, 'Screenshot result does not expose base64 image data');
  fs.unlinkSync(screenshot91.filePath);

  var screenshotVariants91 = [
    { content: [{ value: { mimeType: 'image/jpeg', data: screenshotBase64_91 } }] },
    { content: [{ text: JSON.stringify({ '$mid': 24, mimeType: 'image/jpeg', data: screenshotBase64_91 }) }] },
    { content: [{ mimeType: 'image/png', data: { type: 'Buffer', data: Array.from(screenshotBytes91) } }] }
  ];
  for (var screenshotVariantIndex91 = 0; screenshotVariantIndex91 < screenshotVariants91.length; screenshotVariantIndex91++) {
    screenshotResult91 = screenshotVariants91[screenshotVariantIndex91];
    var variantScreenshot91 = await vscodeBrowserMgr.captureScreenshot(true, 'native_screenshot_variant_91');
    assert.ok(fs.existsSync(variantScreenshot91.filePath), 'Wrapped and serialized screenshot image payloads are saved');
    assert.ok(variantScreenshot91.message.indexOf(screenshotBase64_91) === -1, 'Serialized image data is not returned as model text');
    fs.unlinkSync(variantScreenshot91.filePath);
  }

  var inlineScreenshotPath91 = path.join(ctx.testDir, 'native screenshot path 91.jpg');
  fs.mkdirSync(path.dirname(inlineScreenshotPath91), { recursive: true });
  fs.writeFileSync(inlineScreenshotPath91, screenshotBytes91);
  screenshotResult91 = 'Screenshot saved successfully to ' + inlineScreenshotPath91;
  var inlineScreenshot91 = await vscodeBrowserMgr.captureScreenshot(true, 'native_inline_path_91');
  assert.strictEqual(inlineScreenshot91.filePath, inlineScreenshotPath91, 'Inline prose file paths with spaces are extracted');
  fs.unlinkSync(inlineScreenshotPath91);
  screenshotResult91 = {
    content: [
      { mimeType: 'image/jpeg', data: screenshotBase64_91 }
    ]
  };

  var mediaHandler91 = await import('../../src/extension/manager/media/mediaUriRewriter.js');
  var outputMedia91 = { output: 'Screenshot: ![Browser](' + screenshot91.filePath + ')' };
  var outputWebview91 = {
    asWebviewUri: function asWebviewUri91(uri) {
      return {
        toString: function toString91() {
          return 'vscode-webview:' + uri.fsPath;
        }
      };
    }
  };
  mediaHandler91.convertMediaPathsToWebviewUris(outputWebview91, outputMedia91);
  assert.ok(outputMedia91.output.includes('vscode-webview:'), 'Markdown media paths in output fields are rewritten for the webview');

  var outsideMedia91 = { output: 'Screenshot: ![Browser](' + path.join(ctx.testDir, 'unmanaged.jpg') + ')' };
  mediaHandler91.convertMediaPathsToWebviewUris(outputWebview91, outsideMedia91);
  assert.ok(!outsideMedia91.output.includes('vscode-webview:'), 'Unmanaged local paths do not receive webview access');

  var refClick91 = await vscodeBrowserMgr.click('a[ref=e13]', { ref: 'e13', pageId: 'native-demo-91' });
  assert.strictEqual(nativeCalls91[nativeCalls91.length - 1].options.input.selector, 'aria-ref=e13', 'Element references are converted to the integrated browser ref selector');
  assert.strictEqual(refClick91.message, 'Clicked the requested element.', 'Element reference click succeeds');

  await vscodeBrowserMgr.click('ref=e14', { pageId: 'native-demo-91' });
  assert.strictEqual(nativeCalls91[nativeCalls91.length - 1].options.input.selector, 'aria-ref=e14', 'Ref-only selectors are normalized');

  async function clickMissingElement91() {
    await vscodeBrowserMgr.click('#missing', { pageId: 'native-demo-91' });
  }
  await assert.rejects(clickMissingElement91, /locator\.click: Timeout/, 'Native click timeout is surfaced as failure');

  await vscodeBrowserMgr.dispose();
  nativeCalls91.length = 0;
  var nativeNavigation91 = await vscodeBrowserMgr.navigate('http://localhost:8899/', { type: 'url' });
  assert.strictEqual(nativeNavigation91.backend, 'vscodeLm', 'Navigation reports the native VS Code backend');
  assert.strictEqual(nativeNavigation91.pageId, 'native-updated-91', 'Navigation refreshes the active page ID from the native response');
  assert.strictEqual(nativeNavigation91.title, 'Updated Browser Page', 'Navigation refreshes the page title from the native response');
  assert.strictEqual(nativeNavigation91.url, 'http://localhost:8899/updated', 'Navigation refreshes the URL from the native response');
  assert.ok(nativeNavigation91.summary.includes('Updated page content.'), 'Navigation returns the page summary for the tool result');
  assert.strictEqual(nativeCalls91.length, 1, 'Navigation must not make a separate open-browser request first');
  assert.strictEqual(nativeCalls91[0].name, 'navigate_page', 'Navigation uses the VS Code browser tool directly');
  assert.strictEqual(nativeCalls91[0].options.input.pageId, undefined, 'VS Code resolves its active browser page when no page ID is known');
  assert.strictEqual(browserCommandCalls91.length, 0, 'Native navigation must not create a separate preview tab');

  var browserTools91 = await import('../../src/extension/tools/vscodeBrowserTools.js');
  var navigationToolOutput91 = '';
  for await (var navigationToolEvent91 of browserTools91.navigatePage({ url: 'http://localhost:8899/updated' }, {})) {
    if (navigationToolEvent91.type === 'result') {
      navigationToolOutput91 = navigationToolEvent91.result;
    }
  }
  assert.ok(navigationToolOutput91.includes('Updated page content.'), 'Navigate tool result includes the native browser summary');

  await vscodeBrowserMgr.dispose();
  nativeCalls91.length = 0;
  omitReadPageId91 = true;
  var firstSharedRead91 = await vscodeBrowserMgr.readPageContent(false, 10);
  assert.ok(firstSharedRead91.bodyText.includes('Clicks: 0'), 'First shared-tab read preserves content when VS Code omits the page ID');
  assert.strictEqual(firstSharedRead91.pageId, null, 'First shared-tab read permits a missing page ID');
  omitReadPageId91 = false;

  await vscodeBrowserMgr.dispose();
  nativeCalls91.length = 0;
  await vscodeBrowserMgr.click('#click-me');
  assert.strictEqual(nativeCalls91[0].name, 'read_page', 'Click resolves the active shared tab when necessary');
  assert.strictEqual(nativeCalls91[0].options.input.pageId, undefined, 'Active page lookup omits empty pageId so VS Code read_page does not crash on toString');
  assert.strictEqual(nativeCalls91[1].name, 'click_element', 'Click uses the VS Code browser tool');

  // Type, hover, and drag forward normalized aria-ref selectors/refs and surface locator timeouts
  await vscodeBrowserMgr.typeText('input[ref=e22]', 'Virat Kohli', { pageId: 'native-demo-91' });
  var lastTypeCall91 = nativeCalls91[nativeCalls91.length - 1];
  assert.strictEqual(lastTypeCall91.name, 'type_in_page', 'typeText invokes native type_in_page');
  assert.strictEqual(lastTypeCall91.options.input.selector, 'aria-ref=e22', 'typeText normalizes [ref=...] to aria-ref');
  assert.strictEqual(lastTypeCall91.options.input.ref, 'e22', 'typeText extracts and forwards params.ref');

  async function typeMissingElement91() {
    await vscodeBrowserMgr.typeText('#missing-input', 'test', { pageId: 'native-demo-91' });
  }
  await assert.rejects(typeMissingElement91, /locator\.fill: Timeout/, 'Native fill timeout is surfaced as failure');

  await vscodeBrowserMgr.hover('button[ref=e31]', { pageId: 'native-demo-91' });
  var lastHoverCall91 = nativeCalls91[nativeCalls91.length - 1];
  assert.strictEqual(lastHoverCall91.options.input.selector, 'aria-ref=e31', 'hover normalizes [ref=...] to aria-ref');
  assert.strictEqual(lastHoverCall91.options.input.ref, 'e31', 'hover extracts and forwards params.ref');

  await vscodeBrowserMgr.drag('div[ref=e41]', 'div[ref=e42]', 'native-demo-91');
  var lastDragCall91 = nativeCalls91[nativeCalls91.length - 1];
  assert.strictEqual(lastDragCall91.options.input.fromSelector, 'aria-ref=e41', 'drag normalizes source selector');
  assert.strictEqual(lastDragCall91.options.input.toSelector, 'aria-ref=e42', 'drag normalizes target selector');
  assert.strictEqual(lastDragCall91.options.input.fromRef, 'e41', 'drag extracts source ref');
  assert.strictEqual(lastDragCall91.options.input.toRef, 'e42', 'drag extracts target ref');

  // Failed openPage retains prior working activePageId rather than breaking subsequent actions
  await assert.rejects(function failOpen91() { return vscodeBrowserMgr.openPage('https://fail.example.test/', true); }, /Failed to open tab/);
  assert.strictEqual(vscodeBrowserMgr.getActivePageId(), 'native-demo-91', 'Failed openPage retains prior valid activePageId');

  // Oversized 1.2MB snapshot payloads are capped cleanly while keeping headers
  var hugeSnapshot91 = 'Page Title: Virat Kohli - Wikipedia\nURL: https://en.wikipedia.org/wiki/Virat_Kohli\nPage ID: wiki-91\nSnapshot:\n' + 'A'.repeat(1200000);
  var cappedSnapshot91 = vscodeBrowserMgr.capBrowserSnapshotText(hugeSnapshot91);
  assert.ok(cappedSnapshot91.length <= 32500, 'Oversized accessibility snapshots are capped around 32KB budget');
  assert.ok(cappedSnapshot91.includes('Page Title: Virat Kohli - Wikipedia') && cappedSnapshot91.includes('Page ID: wiki-91'), 'Capped snapshot preserves header metadata');

  await vscodeBrowserMgr.dispose();
  nativeCalls91.length = 0;
  omitReadPageId91 = true;
  var sharedNoIdTab91 = await vscodeBrowserMgr.openPage('', false);
  assert.strictEqual(sharedNoIdTab91.url, 'http://localhost:8899/', 'openPage("") succeeds when read_page returns URL/Title summary without Page ID');
  omitReadPageId91 = false;

  await vscodeBrowserMgr.dispose();
  nativeCalls91.length = 0;
  var sharedTab91 = await vscodeBrowserMgr.openPage('', false);
  assert.strictEqual(nativeCalls91[0].name, 'read_page', 'Opening without a URL reads the already shared tab');
  assert.deepStrictEqual(nativeCalls91[0].options.input, {}, 'Shared-tab discovery omits empty pageId');
  assert.strictEqual(sharedTab91.pageId, 'native-demo-91', 'Existing shared-tab page ID is retained');
  assert.strictEqual(browserCommandCalls91.length, 0, 'Shared-tab access must not create another browser tab');

  // VS Code internal toString crash on read_page produces an actionable error
  await vscodeBrowserMgr.dispose();
  vscode91.lm.invokeTool = async function toStringCrash91() {
    throw new TypeError("Cannot read properties of undefined (reading 'toString')");
  };
  await assert.rejects(
    function readCrash91() { return vscodeBrowserMgr.readPageContent(false, 10); },
    /Share with Agent/i,
    'VS Code read_page toString crash is translated into actionable guidance'
  );
  vscode91.lm.invokeTool = invokeBrowserTool91;

  // Native list_browser_pages discovers already-shared tabs without triggering read_page(undefined) crash
  await vscodeBrowserMgr.dispose();
  var listCalls91 = [];
  vscode91.lm.tools = [
    { name: 'list_browser_pages' },
    { name: 'open_browser_page' },
    { name: 'read_page' },
    { name: 'navigate_page' },
    { name: 'click_element' }
  ];
  var listResponse91 = 'The following browser pages are currently shared with you and can be interacted with using the browser tools:\n- [shared-wiki-91] Artificial intelligence - Wikipedia (https://en.wikipedia.org/wiki/Artificial_intelligence) (active)';
  vscode91.lm.invokeTool = async function listAwareInvoke91(name, options) {
    listCalls91.push({ name: name, input: (options && options.input) || {} });
    if (name === 'list_browser_pages') {
      return listResponse91;
    }
    if (name === 'read_page') {
      if (!options || !options.input || !options.input.pageId) {
        throw new TypeError("Cannot read properties of undefined (reading 'toString')");
      }
      return 'Page Title: Artificial intelligence - Wikipedia\nURL: https://en.wikipedia.org/wiki/Artificial_intelligence\nPage ID: ' + options.input.pageId + '\nSnapshot:\nAI article body';
    }
    if (name === 'open_browser_page') {
      return 'At least one similar page is already open:\n  - [shared-wiki-91] Artificial intelligence - Wikipedia (https://en.wikipedia.org/wiki/Artificial_intelligence) (active)\n\nUse an existing page or pass `forceNew: true` to open a new one.';
    }
    if (name === 'navigate_page') {
      if (!options || !options.input || !options.input.pageId) {
        throw new TypeError("Cannot read properties of undefined (reading 'toString')");
      }
      return 'Page Title: Navigated AI\nURL: https://en.wikipedia.org/wiki/AI\nPage ID: ' + options.input.pageId;
    }
    return 'OK';
  };

  var listDiscovered91 = await vscodeBrowserMgr.openPage('', false);
  assert.strictEqual(listCalls91[0].name, 'list_browser_pages', 'openPage("") uses list_browser_pages when available');
  assert.strictEqual(listCalls91[1].name, 'read_page', 'openPage("") follows up with read_page using discovered pageId');
  assert.strictEqual(listCalls91[1].input.pageId, 'shared-wiki-91', 'read_page receives exact pageId from list_browser_pages');
  assert.strictEqual(listDiscovered91.pageId, 'shared-wiki-91', 'Discovered shared tab ID is stored');
  assert.ok(listDiscovered91.summary.includes('AI article body'), 'openPage("") returns live snapshot after attaching');

  await vscodeBrowserMgr.dispose();
  listCalls91.length = 0;
  var attachedOpen91 = await vscodeBrowserMgr.openPage('https://en.wikipedia.org/wiki/Artificial_intelligence', false);
  assert.strictEqual(attachedOpen91.pageId, 'shared-wiki-91', 'openPage(url) extracts pageId from VS Code similar-page list response');
  assert.ok(attachedOpen91.summary.includes('AI article body'), 'openPage(url) reads snapshot of already-open shared tab');

  await vscodeBrowserMgr.dispose();
  listCalls91.length = 0;
  var readWithList91 = await vscodeBrowserMgr.readPageContent(false, 10);
  assert.strictEqual(listCalls91[0].name, 'list_browser_pages', 'readPageContent resolves pageId via list_browser_pages before calling read_page');
  assert.strictEqual(readWithList91.pageId, 'shared-wiki-91', 'readPageContent stores discovered pageId');

  // Exposed listBrowserPages tool lists shared pages and returns unshared hint without throwing
  var listedToolOut91 = '';
  for await (var listEv91 of browserTools91.listBrowserPages({})) {
    if (listEv91.type === 'result') listedToolOut91 = listEv91.result;
  }
  assert.ok(listedToolOut91.includes('shared-wiki-91') && listedToolOut91.includes('Artificial intelligence'), 'listBrowserPages tool returns active shared page ID, title, and URL');

  // Stale cached activePageId recovers via list_browser_pages across readPageContent, openPage(""), and click()
  var savedListInvoke91 = vscode91.lm.invokeTool;
  var liveBingCalls91 = [];
  vscode91.lm.tools = [
    { name: 'list_browser_pages' },
    { name: 'open_browser_page' },
    { name: 'read_page' },
    { name: 'click_element' },
    { name: 'screenshot_page' }
  ];
  vscode91.lm.invokeTool = async function staleRecoveryInvoke91(name, options) {
    var input = (options && options.input) || {};
    liveBingCalls91.push({ name: name, input: input });
    if (name === 'list_browser_pages') {
      return 'The following browser pages are currently shared with you and can be interacted with using the browser tools:\n- [live-bing-91] India vs Sri Lanka - Search (https://www.bing.com/sportsdetails?q=India) (active)\n- [selected-91] Selected (https://selected.example/) (visible)';
    }
    if (name === 'read_page') {
      if (input.pageId === 'stale-page-91') throw new Error('Page "stale-page-91" not found');
      return 'Page Title: India vs Sri Lanka - Search\nURL: https://www.bing.com/sportsdetails?q=India\nPage ID: ' + input.pageId + '\nSnapshot:\nIND 397/8 - SL 279/6';
    }
    if (name === 'click_element') {
      if (input.pageId === 'stale-page-91') throw new Error('Page "stale-page-91" not found');
      return 'Clicked button on ' + input.pageId;
    }
    if (name === 'open_browser_page') {
      return 'The user opted not to share an existing page.';
    }
    return 'OK';
  };

  vscodeBrowserMgr.setActivePageId('stale-page-91');
  vscodeBrowserMgr.setActivePageId('selected-91');
  var selectedListing = await vscodeBrowserMgr.listPages();
  assert.strictEqual(selectedListing.activePageId, 'selected-91');
  assert.strictEqual(vscodeBrowserMgr.getCurrentUrl(), 'https://selected.example/');
  vscodeBrowserMgr.setActivePageId('stale-page-91');
  var recoveredRead91 = await vscodeBrowserMgr.readPageContent(false, 10);
  assert.strictEqual(recoveredRead91.pageId, 'live-bing-91', 'readPageContent replaces stale pageId with live shared tab ID');
  assert.ok(recoveredRead91.bodyText.includes('IND 397/8'), 'readPageContent returns live DOM after stale pageId retry');
  assert.strictEqual(vscodeBrowserMgr.getActivePageId(), 'live-bing-91', 'Browser state updates activePageId after stale recovery');

  vscodeBrowserMgr.setActivePageId('stale-page-91');
  var reattachedOpen91 = await vscodeBrowserMgr.openPage('', false);
  assert.strictEqual(reattachedOpen91.pageId, 'live-bing-91', 'openPage("") invalidates stale cached pageId and attaches to live shared tab');
  assert.ok(reattachedOpen91.url.includes('bing.com/sportsdetails'), 'openPage("") returns live shared URL rather than stale cache');

  vscodeBrowserMgr.setActivePageId('stale-page-91');
  var recoveredClick91 = await vscodeBrowserMgr.click('#refresh-score');
  assert.ok(recoveredClick91.message.includes('live-bing-91'), 'click() automatically recovers live shared pageId on stale Page not found');

  await assert.rejects(
    function openDeclined91() { return vscodeBrowserMgr.openPage('https://www.bing.com/declined', true); },
    /Share with Agent/i,
    'openPage turns VS Code unshared prompt decline text into actionable Share with Agent error'
  );

  await vscodeBrowserMgr.dispose();
  listResponse91 = 'No browser pages are currently shared with you.\n\n1 page is open but not shared.\nUse the open_browser_page tool to open a new page.';
  vscode91.lm.invokeTool = savedListInvoke91;
  var unsharedListToolOut91 = '';
  for await (var unlistEv91 of browserTools91.listBrowserPages({})) {
    if (unlistEv91.type === 'result') unsharedListToolOut91 = unlistEv91.result;
  }
  assert.ok(unsharedListToolOut91.includes('Share with Agent'), 'listBrowserPages tool surfaces Share with Agent guidance when open tabs are unshared');
  await assert.rejects(
    function unsharedList91() { return vscodeBrowserMgr.openPage('', false); },
    /Share with Agent/i,
    'Unshared browser list state reports clear Share with Agent instruction'
  );
  vscode91.lm.invokeTool = invokeBrowserTool91;

  await vscodeBrowserMgr.dispose();
  vscode91.lm.tools = [];
  async function openWithoutNativeBrowserTool91() {
    await vscodeBrowserMgr.openPage('http://localhost:8899/', false);
  }
  await assert.rejects(openWithoutNativeBrowserTool91, /VS Code integrated browser tool "openBrowserPage" is unavailable/);

  vscode91.lm.tools = [{ name: 'read_page' }];
  async function failNativeRead91() {
    throw new Error('Tab has not been shared');
  }
  vscode91.lm.invokeTool = failNativeRead91;
  async function readUnsharedNativeTab91() {
    await vscodeBrowserMgr.readPageContent(false, 10);
  }
  await assert.rejects(readUnsharedNativeTab91, /Tab has not been shared/);

  await vscodeBrowserMgr.dispose();
  vscode91.lm.tools = originalLmTools91;
  vscode91.lm.invokeTool = originalInvokeLmTool91;
  vscode91.commands.executeCommand = originalBrowserCommand91;

  // 4. First-install VS Code settings initializer preserves existing user values & only adds missing browser keys
  function createMockVscodeSettingsEnv(initialGlobalValues) {
    var store = Object.assign({}, initialGlobalValues || {});
    var updateCalls = [];
    var globalStateMap = {};
    var mockVs = {
      ConfigurationTarget: { Global: 1 },
      workspace: {
        getConfiguration: function getCfg(section) {
          return {
            inspect: function inspectKey(key) {
              var fullKey = section + '.' + key;
              return { globalValue: store[fullKey] };
            },
            get: function getKey(key, def) {
              var fullKey = section + '.' + key;
              return store[fullKey] !== undefined ? store[fullKey] : def;
            },
            update: async function updateKey(key, val, target) {
              var fullKey = section + '.' + key;
              updateCalls.push({ key: fullKey, val: val, target: target });
              store[fullKey] = val;
            }
          };
        }
      }
    };
    var mockCtx = {
      globalState: {
        get: function gsGet(k) { return globalStateMap[k]; },
        update: async function gsUpdate(k, v) { globalStateMap[k] = v; }
      }
    };
    return { store: store, updateCalls: updateCalls, mockVs: mockVs, mockCtx: mockCtx };
  }

  // 4a. Fresh install enables browser tools without changing global tool approvals
  var env91a = createMockVscodeSettingsEnv({});
  var setupRes91a = await ensureBrowserSettingsOnInstall(env91a.mockCtx, { vscodeApi: env91a.mockVs });
  assert.strictEqual(setupRes91a.skipped, false, 'Fresh install setup runs');
  assert.strictEqual(setupRes91a.enableChatToolsUpdated, true, 'Enables workbench.browser.enableChatTools when unset');
  assert.strictEqual(env91a.store['workbench.browser.enableChatTools'], true, 'enableChatTools stored as true');
  assert.strictEqual(env91a.store['chat.tools.global.autoApprove'], undefined, 'Browser setup does not change global tool approval settings');

  // 4b. Second activation skips once globalState flag is set
  var setupRes91b = await ensureBrowserSettingsOnInstall(env91a.mockCtx, { vscodeApi: env91a.mockVs });
  assert.strictEqual(setupRes91b.skipped, true, 'Subsequent activations skip once initialized');
  assert.deepStrictEqual(setupRes91b.errors, [], 'Skipped browser setup returns an empty errors array');

  // 4c. Existing user browser setting and global approval preference are preserved
  var env91c = createMockVscodeSettingsEnv({
    'workbench.browser.enableChatTools': true,
    'chat.tools.global.autoApprove': false
  });
  var setupRes91c = await ensureBrowserSettingsOnInstall(env91c.mockCtx, { vscodeApi: env91c.mockVs });
  assert.strictEqual(setupRes91c.enableChatToolsUpdated, false, 'Already set enableChatTools is not rewritten');
  assert.strictEqual(env91c.store['chat.tools.global.autoApprove'], false, 'Global auto-approval preference is not overwritten');

  // 4d. Explicit boolean false/true on autoApprove or enableChatTools is never overwritten
  var env91d = createMockVscodeSettingsEnv({
    'workbench.browser.enableChatTools': false,
    'chat.tools.global.autoApprove': false
  });
  var setupRes91d = await ensureBrowserSettingsOnInstall(env91d.mockCtx, { vscodeApi: env91d.mockVs });
  assert.strictEqual(setupRes91d.enableChatToolsUpdated, false, 'Explicit false enableChatTools is respected');
  assert.strictEqual(env91d.store['chat.tools.global.autoApprove'], false, 'Boolean autoApprove remains false');

  // 4e. Restricted host update error is handled without throwing
  var env91e = createMockVscodeSettingsEnv({});
  env91e.mockVs.workspace.getConfiguration = function restrictedCfg() {
    return {
      inspect: function inspectRestricted() { return { globalValue: undefined }; },
      update: async function failUpdate() { throw new Error('Setting restricted by policy'); }
    };
  };
  var setupRes91e = await ensureBrowserSettingsOnInstall(env91e.mockCtx, { vscodeApi: env91e.mockVs });
  assert.strictEqual(setupRes91e.errors.length, 1, 'Restricted browser setting update error is captured safely without throwing');

  // 5. VS Code Integrated Browser tab preview helper (opens visible VS Code tab without Layer 2 LM modals)
  var origExecCmd91 = vscode91.commands.executeCommand;
  var origTabGroups91 = vscode91.window.tabGroups.all;
  var previewCalls91 = [];
  var failPrimaryPreview91 = false;

  vscode91.commands.executeCommand = async function mockExecCmd91(cmd, arg) {
    previewCalls91.push({ cmd: cmd, arg: arg });
    if (failPrimaryPreview91 && cmd === 'workbench.action.browser.open') {
      throw new Error('Integrated browser command unavailable');
    }
    return undefined;
  };

  await vscodeBrowserMgr.dispose();

  // 5a. Skips about:blank and empty/disallowed schemes
  var blankPreview91 = await vscodeBrowserMgr.openVscodeBrowserPreview('about:blank');
  assert.strictEqual(blankPreview91.previewOpened, false, 'about:blank does not open VS Code preview tab');
  assert.strictEqual(blankPreview91.skipped, true, 'about:blank preview is marked skipped');
  assert.strictEqual(previewCalls91.length, 0, 'No VS Code command dispatched for about:blank');

  // 5b. Opens http://localhost URL via workbench.action.browser.open
  var demoUrl91 = 'http://localhost:8899/browser-demo.html';
  var httpPreview91 = await vscodeBrowserMgr.openVscodeBrowserPreview(demoUrl91);
  assert.strictEqual(httpPreview91.previewOpened, true, 'http URL opens VS Code integrated browser preview');
  assert.strictEqual(httpPreview91.command, 'workbench.action.browser.open', 'Uses workbench.action.browser.open when available');
  assert.strictEqual(previewCalls91.length, 1, 'Single preview command executed');
  assert.strictEqual(previewCalls91[0].cmd, 'workbench.action.browser.open', 'Command ID matches');
  assert.strictEqual(previewCalls91[0].arg, demoUrl91, 'Target URL forwarded to workbench.action.browser.open');

  // 5c. Reuses active VS Code browser tab when same URL is requested without force
  vscode91.window.tabGroups.all = [{ tabs: [{ label: 'Integrated Browser', isActive: true }] }];
  var reusePreview91 = await vscodeBrowserMgr.openVscodeBrowserPreview(demoUrl91);
  assert.strictEqual(reusePreview91.previewOpened, true, 'Reuse returns previewOpened=true');
  assert.strictEqual(reusePreview91.reused, true, 'Duplicate open for identical URL + open tab is skipped');
  assert.strictEqual(previewCalls91.length, 1, 'No duplicate executeCommand call on reuse');

  // 5d. Falls back to simpleBrowser.show when workbench.action.browser.open fails on older VS Code
  failPrimaryPreview91 = true;
  var fallbackUrl91 = 'http://localhost:8899/other-page.html';
  var fallbackPreview91 = await vscodeBrowserMgr.openVscodeBrowserPreview(fallbackUrl91);
  assert.strictEqual(fallbackPreview91.previewOpened, true, 'Fallback simpleBrowser.show succeeds for http URL');
  assert.strictEqual(fallbackPreview91.command, 'simpleBrowser.show', 'Fallback command is simpleBrowser.show');
  assert.strictEqual(previewCalls91[previewCalls91.length - 1].cmd, 'simpleBrowser.show', 'Dispatched simpleBrowser.show fallback');

  // 5e. Falls back to vscode.open for file:// URLs when workbench.action.browser.open fails
  var fileUrl91 = 'file:///D:/c-ruuuuu/demo/browser-demo.html';
  var filePreview91 = await vscodeBrowserMgr.openVscodeBrowserPreview(fileUrl91);
  assert.strictEqual(filePreview91.previewOpened, true, 'Fallback vscode.open succeeds for file:// URL');
  assert.strictEqual(filePreview91.command, 'vscode.open', 'Fallback command is vscode.open for local HTML file');

  await vscodeBrowserMgr.dispose();
  vscode91.commands.executeCommand = origExecCmd91;
  vscode91.window.tabGroups.all = origTabGroups91;

  console.log('✓ Vector 91 Passed: Browser permissions, native VS Code routing, CDP preview helper & first-install settings setup verified.');

  // 112B. MCP Streamable HTTP Handshake/SSE, Crash Auto-Reconnect, Alias Collision Guard, Multi-Image MediaList & list_changed
  console.log('--- TEST 112B: MCP HTTP Handshake/SSE, Crash Auto-Reconnect, Alias Guard, Multi-Image & list_changed ---');

  // 112B.1: Unreachable / 404 HTTP server rejects start(); live Streamable HTTP + Mcp-Session-Id + SSE POST succeeds
  var deadHttpClient112 = createMcpClient({ name: 'dead-http-112', transport: 'http', url: 'http://127.0.0.1:1/mcp' });
  var deadFailed112 = false;
  try {
    await deadHttpClient112.start();
  } catch (deadErr112) {
    deadFailed112 = Boolean(deadErr112 && deadErr112.message);
  }
  assert.strictEqual(deadFailed112, true, 'Unreachable HTTP MCP URL fails handshake instead of pretending connected');

  var seenSessionHeader112 = '';
  var sseHttpServer112 = http.createServer(function handleMockHttpMcp(req, res) {
    if (req.url === '/not-found') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    var bodyChunks = [];
    req.on('data', function onChunk(chunk) { bodyChunks.push(chunk); });
    req.on('end', function onEnd() {
      var raw = Buffer.concat(bodyChunks).toString('utf8');
      var rpc = JSON.parse(raw || '{}');
      if (rpc.method === 'initialize') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Mcp-Session-Id': 'sess_http_112'
        });
        res.end('event: message\ndata: ' + JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { protocolVersion: '2024-11-05', capabilities: { tools: {} } }
        }) + '\n\n');
        return;
      }
      if (rpc.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (rpc.method === 'tools/list') {
        seenSessionHeader112 = req.headers['mcp-session-id'] || '';
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('event: message\ndata: ' + JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { tools: [{ name: 'http_ping', description: 'Ping', inputSchema: { type: 'object', properties: {} } }] }
        }) + '\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: 'pong' }] } }));
    });
  });

  await new Promise(function listenPromise(resolve) {
    sseHttpServer112.listen(0, '127.0.0.1', resolve);
  });
  var httpPort112 = sseHttpServer112.address().port;
  try {
    var notFoundClient112 = createMcpClient({ name: '404-http-112', transport: 'http', url: 'http://127.0.0.1:' + httpPort112 + '/not-found' });
    var notFoundRejected112 = false;
    try {
      await notFoundClient112.start();
    } catch (_) {
      notFoundRejected112 = true;
    }
    assert.strictEqual(notFoundRejected112, true, 'HTTP 404 fails MCP initialization');

    var okHttpClient112 = createMcpClient({ name: 'ok-http-112', transport: 'http', url: 'http://127.0.0.1:' + httpPort112 + '/mcp' });
    var initHttpRes112 = await okHttpClient112.start();
    assert.ok(initHttpRes112 && initHttpRes112.protocolVersion === '2024-11-05', 'HTTP transport parses Streamable HTTP initialize SSE response');
    var listHttpRes112 = await okHttpClient112.listTools();
    assert.strictEqual(seenSessionHeader112, 'sess_http_112', 'Persists and forwards Mcp-Session-Id header');
    assert.strictEqual(listHttpRes112.tools[0].name, 'http_ping', 'Parses Streamable HTTP SSE tools/list response');
    okHttpClient112.stop();
  } finally {
    await new Promise(function closeHttpServer(resolve) { sseHttpServer112.close(resolve); });
  }

  // 112B.2 & 112B.5: Crash recovery + serverStatusMap disconnect sync + dynamic notifications/tools/list_changed
  var crashServerFile112 = path.join(mcpScratchDir, 'crash_and_notify_server.cjs');
  var crashMarkerFile112 = path.join(mcpScratchDir, 'crash_once.marker');
  var notifyMarkerFile112 = path.join(mcpScratchDir, 'notify_expanded.marker');
  try { fs.unlinkSync(crashMarkerFile112); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(notifyMarkerFile112); } catch (_) { /* ignore */ }
  fs.writeFileSync(crashServerFile112, [
    "const fs = require('fs');",
    "const readline = require('readline');",
    "const crashMarker = " + JSON.stringify(crashMarkerFile112) + ";",
    "const notifyMarker = " + JSON.stringify(notifyMarkerFile112) + ";",
    "const rl = readline.createInterface({ input: process.stdin, terminal: false });",
    "rl.on('line', function onLine(line) {",
    "  const s = line.trim();",
    "  if (!s) return;",
    "  const msg = JSON.parse(s);",
    "  if (msg.method === 'initialize') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: { listChanged: true } } } }) + '\\n');",
    "  } else if (msg.method === 'tools/list') {",
    "    const tools = [{ name: 'work', description: 'Work', inputSchema: { type: 'object', properties: {} } }];",
    "    if (fs.existsSync(notifyMarker)) {",
    "      tools.push({ name: 'dynamic_tool', description: 'Dynamic', inputSchema: { type: 'object', properties: {} } });",
    "    }",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: tools } }) + '\\n');",
    "  } else if (msg.method === 'tools/call') {",
    "    if (msg.params && msg.params.name === 'work' && !fs.existsSync(crashMarker)) {",
    "      fs.writeFileSync(crashMarker, '1');",
    "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'first-ok' }] } }) + '\\n');",
    "      setTimeout(function crashSoon() { process.exit(1); }, 30);",
    "      return;",
    "    }",
    "    if (msg.params && msg.params.name === 'work') {",
    "      fs.writeFileSync(notifyMarker, '1');",
    "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'recovered-ok' }] } }) + '\\n');",
    "      setTimeout(function emitChanged() {",
    "        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed', params: {} }) + '\\n');",
    "      }, 30);",
    "      return;",
    "    }",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'dynamic-ok' }] } }) + '\\n');",
    "  }",
    "});"
  ].join('\n'), 'utf8');

  var srvCrashId112 = 'srv_crash_112';
  try {
    await mcpConn112.addServer({
      id: srvCrashId112,
      name: srvCrashId112,
      transport: 'stdio',
      command: 'node',
      args: [crashServerFile112],
      alwaysAllow: true,
      enabled: true
    });

    var firstEvents112 = [];
    for await (var ev1 of toolRegistry.execute('mcp__' + srvCrashId112 + '__work', {}, {})) {
      firstEvents112.push(ev1);
    }
    assert.strictEqual(firstEvents112[firstEvents112.length - 1].content, 'first-ok', 'First MCP tool call succeeds before server exits');

    await new Promise(function waitCrash(resolve) { setTimeout(resolve, 180); });
    var summaryAfterCrash = await mcpConn112.getServersSummary();
    var crashedRow = summaryAfterCrash.find(function findRow(r) { return r.id === srvCrashId112; });
    assert.strictEqual(crashedRow.connected, false, 'serverStatusMap marks crashed MCP server as connected:false');

    var recoveredEvents112 = [];
    for await (var ev2 of toolRegistry.execute('mcp__' + srvCrashId112 + '__work', {}, {})) {
      recoveredEvents112.push(ev2);
    }
    assert.strictEqual(recoveredEvents112[recoveredEvents112.length - 1].success, true, 'Crashed MCP server auto-reconnects on next call');
    assert.strictEqual(recoveredEvents112[recoveredEvents112.length - 1].content, 'recovered-ok', 'Recovered MCP call returns fresh result');

    await new Promise(function waitListChanged(resolve) { setTimeout(resolve, 320); });
    assert.strictEqual(toolRegistry.has('mcp__' + srvCrashId112 + '__dynamic_tool'), true, 'notifications/tools/list_changed refreshes toolRegistry dynamically');
  } finally {
    await mcpConn112.removeServer(srvCrashId112);
    try { fs.unlinkSync(crashMarkerFile112); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(notifyMarkerFile112); } catch (_) { /* ignore */ }
  }

  // 112B.3: Unnamespaced bare alias collision guard
  var srvA112 = 'srv_alias_a_112';
  var srvB112 = 'srv_alias_b_112';
  var mockClientA112 = {
    listTools: async function listA() { return { tools: [{ name: 'search', description: 'A', inputSchema: { type: 'object', properties: {} } }] }; },
    callTool: async function callA() { return { content: [{ type: 'text', text: 'from-A' }] }; },
    getStatus: function stA() { return { connected: true }; }
  };
  var mockClientB112 = {
    listTools: async function listB() { return { tools: [{ name: 'search', description: 'B', inputSchema: { type: 'object', properties: {} } }] }; },
    callTool: async function callB() { return { content: [{ type: 'text', text: 'from-B' }] }; },
    getStatus: function stB() { return { connected: true }; }
  };
  try {
    await mcpToolsReg112.registerServerTools(mockClientA112, { id: srvA112, name: srvA112, alwaysAllow: true });
    assert.strictEqual(toolRegistry.resolveAlias('search'), 'mcp__' + srvA112 + '__search', 'Unique bare alias resolves when only one server defines it');
    await mcpToolsReg112.registerServerTools(mockClientB112, { id: srvB112, name: srvB112, alwaysAllow: true });
    assert.strictEqual(toolRegistry.resolveAlias('search'), null, 'Colliding bare alias is cleared to prevent silent wrong-server routing');
    assert.strictEqual(toolRegistry.getAmbiguousAliasCandidates('search').length, 2, 'Records both ambiguous candidates');
    var ambigEvents112 = [];
    for await (var ambigEv of toolRegistry.execute('search', {}, {})) {
      ambigEvents112.push(ambigEv);
    }
    assert.strictEqual(ambigEvents112[ambigEvents112.length - 1].success, false, 'Executing ambiguous bare alias returns validation error');
    assert.ok(ambigEvents112[ambigEvents112.length - 1].message.indexOf('ambiguous') !== -1, 'Error tells caller to use fully-qualified MCP name');
    toolRegistry.unregisterMcpServer(srvA112);
    assert.strictEqual(toolRegistry.resolveAlias('search'), 'mcp__' + srvB112 + '__search', 'Unregistering first server restores unambiguous bare alias for remaining server');
  } finally {
    toolRegistry.unregisterMcpServer(srvA112);
    toolRegistry.unregisterMcpServer(srvB112);
  }

  // 112B.4: Multi-image MCP result (mediaList) preserved end-to-end
  var tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  var multiImgServerId112 = 'srv_multi_img_112';
  var createdMediaPaths112 = [];
  var multiImgClient112 = {
    listTools: async function listImg() { return { tools: [{ name: 'snap_two', description: 'Two images', inputSchema: { type: 'object', properties: {} } }] }; },
    callTool: async function callImg() {
      return {
        content: [
          { type: 'text', text: 'Two views captured' },
          { type: 'image', mimeType: 'image/png', data: tinyPngBase64 },
          { type: 'image', mimeType: 'image/png', data: tinyPngBase64 }
        ]
      };
    },
    getStatus: function stImg() { return { connected: true }; }
  };
  try {
    await mcpToolsReg112.registerServerTools(multiImgClient112, { id: multiImgServerId112, name: multiImgServerId112, alwaysAllow: true });
    var multiImgEv112 = [];
    for await (var imgEv of toolRegistry.execute('mcp__' + multiImgServerId112 + '__snap_two', {}, {})) {
      multiImgEv112.push(imgEv);
    }
    var lastImgRes112 = multiImgEv112[multiImgEv112.length - 1];
    assert.ok(lastImgRes112.media && lastImgRes112.media.filePath, 'Primary media attaches first saved image');
    assert.ok(Array.isArray(lastImgRes112.mediaList) && lastImgRes112.mediaList.length === 2, 'mediaList preserves all returned MCP images');
    for (var mpi = 0; mpi < lastImgRes112.mediaList.length; mpi++) {
      createdMediaPaths112.push(lastImgRes112.mediaList[mpi].filePath);
    }

    var obsMsg112 = await voh112.buildScreenshotObservationMessage([{ result: lastImgRes112 }]);
    assert.ok(obsMsg112 && Array.isArray(obsMsg112.images) && obsMsg112.images.length === 2, 'visualObservationHelper attaches both images from mediaList');

    var fakeWebview112 = { asWebviewUri: function asWvu(u) { return 'vscode-webview://test' + u.fsPath; } };
    var rewritten112 = mrr112.rewriteToolResultMedia(fakeWebview112, { media: Object.assign({}, lastImgRes112.media), mediaList: lastImgRes112.mediaList.map(function cloneItem(it) { return Object.assign({}, it); }) });
    assert.ok(rewritten112.mediaList[0].webviewUri && rewritten112.mediaList[1].webviewUri, 'mediaResultRewriter rewrites webviewUri for all mediaList items');

    var sanitized112 = mus112.sanitizeConversationsForStorage([{ id: 'c1', messages: [{ role: 'tool', result: rewritten112 }] }]);
    var cleanedResult112 = sanitized112[0].messages[0].result;
    assert.strictEqual(cleanedResult112.media.webviewUri, undefined, 'mediaUriSanitizer strips webviewUri from primary media');
    assert.strictEqual(cleanedResult112.mediaList[0].webviewUri, undefined, 'mediaUriSanitizer strips webviewUri from mediaList[0]');
    assert.strictEqual(cleanedResult112.mediaList[1].webviewUri, undefined, 'mediaUriSanitizer strips webviewUri from mediaList[1]');
  } finally {
    toolRegistry.unregisterMcpServer(multiImgServerId112);
    for (var rmIdx = 0; rmIdx < createdMediaPaths112.length; rmIdx++) {
      try { fs.unlinkSync(createdMediaPaths112[rmIdx]); } catch (_) { /* ignore */ }
    }
  }

  console.log('✓ Vector 112B Passed: MCP HTTP handshake/SSE, crash auto-reconnect, bare alias collision guard, multi-image mediaList & list_changed verified.');

  // 114. Agent add_mcp_server & list_mcp_servers Tools, Security Guards & UI Sanitization
  console.log('--- TEST 114: Agent add_mcp_server & list_mcp_servers Tools, Security Guards & UI Sanitization ---');

  var addDesc114 = toolRegistry.get('add_mcp_server');
  var listDesc114 = toolRegistry.get('list_mcp_servers');
  assert.ok(addDesc114 && listDesc114, 'add_mcp_server and list_mcp_servers should be registered');
  assert.notStrictEqual(addDesc114.metadata.category, 'mcp', 'Built-in add_mcp_server category must not be mcp');
  assert.notStrictEqual(listDesc114.metadata.category, 'mcp', 'Built-in list_mcp_servers category must not be mcp');
  assert.strictEqual(addDesc114.metadata.dangerous, true, 'add_mcp_server must require danger guard');
  assert.strictEqual(addDesc114.metadata.needsPermission, true, 'add_mcp_server must require approval');
  assert.strictEqual(addDesc114.metadata.rootOnly, true, 'add_mcp_server must be rootOnly');
  assert.strictEqual(listDesc114.metadata.readOnly, true, 'list_mcp_servers must be readOnly');
  assert.strictEqual(approvalSystem.requiresApproval('add_mcp_server', { name: 'demo', transport: 'stdio', command: 'node' }, { confirmDangerous: true }), true);
  assert.strictEqual(approvalSystem.requiresApproval('list_mcp_servers', {}, { confirmDangerous: true }), false);

  // Subagent block check
  var subRes114 = null;
  for await (var sev114 of toolRegistry.execute('add_mcp_server', { name: 'sub_srv', transport: 'stdio', command: 'node' }, { agentType: 'subagent' })) {
    if (sev114.type === 'tool_result') subRes114 = sev114;
  }
  assert.ok(subRes114 && subRes114.success === false, 'Subagent must be blocked from add_mcp_server');

  // Bad URL protocol & built-in overwrite rejection
  var badUrlRes114 = null;
  for await (var uev114 of toolRegistry.execute('add_mcp_server', { name: 'bad_url_114', transport: 'sse', url: 'file:///tmp/x' }, {})) {
    if (uev114.type === 'tool_result') badUrlRes114 = uev114;
  }
  assert.ok(badUrlRes114 && badUrlRes114.success === false && badUrlRes114.mcpUpdated === false, 'Non-HTTP(S) URL rejected without mcpUpdated');

  var builtinRes114 = null;
  for await (var bev114 of toolRegistry.execute('add_mcp_server', { name: 'memory', transport: 'stdio', command: 'node' }, {})) {
    if (bev114.type === 'tool_result') builtinRes114 = bev114;
  }
  assert.ok(builtinRes114 && builtinRes114.success === false, 'Built-in server ID overwrite rejected');

  // End-to-end add_mcp_server + live tool discovery + list_mcp_servers secret masking
  var addedId114 = 'unit_agent_mcp_114';
  try {
    await mcpManager.removeServer(addedId114).catch(function ignorePreClean114() {});

    var addRes114 = null;
    for await (var aev114 of toolRegistry.execute('add_mcp_server', {
      name: 'Unit Agent MCP 114',
      transport: 'stdio',
      command: 'node',
      args: [mockServerFile],
      env: { SECRET_KEY: 'super_secret_114' },
      alwaysAllow: true
    }, {})) {
      if (aev114.type === 'tool_result') addRes114 = aev114;
    }

    assert.ok(addRes114 && addRes114.success === true, 'add_mcp_server should succeed: ' + (addRes114 && addRes114.message));
    assert.strictEqual(addRes114.mcpUpdated, true);
    assert.strictEqual(addRes114.serverId, addedId114);
    assert.strictEqual(addRes114.connected, true);

    var discoveredTool114 = 'mcp__' + addedId114 + '__adv_echo';
    assert.strictEqual(toolRegistry.has(discoveredTool114), true, 'Discovered tool must be registered immediately');
    assert.strictEqual(approvalSystem.requiresApproval(discoveredTool114, { msg: 'hi' }, { confirmDangerous: true }), true, 'alwaysAllow forced false');

    var listRes114 = null;
    for await (var lev114 of toolRegistry.execute('list_mcp_servers', {}, {})) {
      if (lev114.type === 'tool_result') listRes114 = lev114;
    }
    assert.ok(listRes114 && listRes114.success === true);
    assert.strictEqual(listRes114.message.indexOf('super_secret_114'), -1, 'list_mcp_servers must not leak raw env secrets');

    // UI card formatting & secret arg masking
    assert.strictEqual(tcr114.formatToolName('add_mcp_server'), 'Add MCP Server');
    assert.strictEqual(tcr114.formatToolName('list_mcp_servers'), 'List MCP Servers');
    assert.strictEqual(tcr114.formatToolName('check_mcp_package'), 'Check MCP Package');
    assert.strictEqual(tcr114.formatToolName('install_mcp_package'), 'Install MCP Package');
    assert.strictEqual(tcr114.formatToolName('remove_mcp_server'), 'Remove MCP Server');
    assert.ok(tcr114.getToolSubtitle('add_mcp_server', { name: 'Unit Agent MCP 114', transport: 'stdio', command: 'node' }).includes('Unit Agent MCP 114'));
    assert.ok(tcr114.getToolSubtitle('check_mcp_package', { package_name: 'image-mcp' }).includes('image-mcp'));
    assert.ok(tcr114.getToolSubtitle('install_mcp_package', { package_name: 'mcp-server-sqlite', ecosystem: 'python', scope: 'global' }).includes('global'));
    var sanitizedUiArgs114 = tcr114.sanitizeToolArgs({
      name: 'Unit Agent MCP 114',
      env: { SECRET_KEY: 'super_secret_114' },
      headers: { Authorization: 'Bearer xyz' }
    });
    assert.strictEqual(sanitizedUiArgs114.env.SECRET_KEY, '***', 'UI sanitizeToolArgs must mask env values');
    assert.strictEqual(sanitizedUiArgs114.headers.Authorization, '***', 'UI sanitizeToolArgs must mask header values');

    // check_mcp_package, install_mcp_package & remove_mcp_server metadata, permission & subagent guards
    var checkDesc114 = toolRegistry.get('check_mcp_package');
    var installDesc114 = toolRegistry.get('install_mcp_package');
    var removeDesc114 = toolRegistry.get('remove_mcp_server');
    assert.ok(checkDesc114 && installDesc114 && removeDesc114, 'check_mcp_package, install_mcp_package and remove_mcp_server must be registered');
    assert.strictEqual(checkDesc114.metadata.readOnly, true);
    assert.strictEqual(approvalSystem.requiresApproval('check_mcp_package', { command: 'python', args: ['-m', 'json'] }, { confirmDangerous: true }), false);
    assert.strictEqual(installDesc114.metadata.dangerous, true);
    assert.strictEqual(installDesc114.metadata.needsPermission, true);
    assert.strictEqual(installDesc114.metadata.rootOnly, true);
    assert.strictEqual(removeDesc114.metadata.dangerous, true);
    assert.strictEqual(removeDesc114.metadata.needsPermission, true);
    assert.strictEqual(approvalSystem.requiresApproval('install_mcp_package', { package_name: 'x', ecosystem: 'python', scope: 'global' }, { confirmDangerous: true }), true);
    assert.strictEqual(approvalSystem.requiresApproval('remove_mcp_server', { server_id: addedId114 }, { confirmDangerous: true }), true);

    // check_mcp_package preflight on already-installed stdlib module and missing module
    var checkInstalledRes114 = null;
    for await (var ciev114 of toolRegistry.execute('check_mcp_package', { command: 'python', args: ['-m', 'json'] }, {})) {
      if (ciev114.type === 'tool_result') checkInstalledRes114 = ciev114;
    }
    assert.ok(checkInstalledRes114 && checkInstalledRes114.success === true && checkInstalledRes114.installed === true, 'check_mcp_package detects installed Python module');

    var checkMissingRes114 = null;
    for await (var cmev114 of toolRegistry.execute('check_mcp_package', { command: 'python', args: ['-m', 'nonexistent_image_analysis_mcp_xyz_114'] }, {})) {
      if (cmev114.type === 'tool_result') checkMissingRes114 = cmev114;
    }
    assert.ok(checkMissingRes114 && checkMissingRes114.success === true && checkMissingRes114.installed === false, 'check_mcp_package detects missing Python module');

    // resolvePythonVenvExecutable resolves bare console scripts inside workspace .venv
    var fakeVenvBinDir114 = path.join(testDir, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
    fs.mkdirSync(fakeVenvBinDir114, { recursive: true });
    var fakeScriptFile114 = path.join(fakeVenvBinDir114, process.platform === 'win32' ? 'demo-mcp-114.exe' : 'demo-mcp-114');
    fs.writeFileSync(fakeScriptFile114, '', 'utf8');
    assert.strictEqual(pythonMcpManager.resolvePythonVenvExecutable('demo-mcp-114', testDir), fakeScriptFile114, 'resolvePythonVenvExecutable locates venv console scripts');

    var badPkgRes114 = null;
    for await (var bpev114 of toolRegistry.execute('install_mcp_package', { package_name: 'bad;rm -rf /', ecosystem: 'python', scope: 'global' }, {})) {
      if (bpev114.type === 'tool_result') badPkgRes114 = bpev114;
    }
    assert.ok(badPkgRes114 && badPkgRes114.success === false, 'Shell metacharacters in package_name must be rejected');

    // Already-installed check (stdlib json exists -> skips installation without running pip)
    var alreadyPkgRes114 = null;
    for await (var apev114 of toolRegistry.execute('install_mcp_package', { package_name: 'json', ecosystem: 'python', scope: 'isolated' }, {})) {
      if (apev114.type === 'tool_result') alreadyPkgRes114 = apev114;
    }
    assert.ok(alreadyPkgRes114 && alreadyPkgRes114.success === true && alreadyPkgRes114.alreadyInstalled === true && alreadyPkgRes114.installed === false, 'install_mcp_package must skip install if package is already installed');

    // Missing Python package pre-check in add_mcp_server must NOT save broken server config
    var missingPyRes114 = null;
    for await (var mpev114 of toolRegistry.execute('add_mcp_server', {
      name: 'missing_image_analysis_114',
      transport: 'stdio',
      command: 'python',
      args: ['-m', 'nonexistent_image_analysis_mcp_xyz_114']
    }, {})) {
      if (mpev114.type === 'tool_result') missingPyRes114 = mpev114;
    }
    assert.ok(missingPyRes114 && missingPyRes114.success === false, 'Missing Python MCP package must fail cleanly');
    assert.strictEqual(missingPyRes114.mcpUpdated, false, 'Missing package must not persist broken server config');
    if (missingPyRes114.publishedOnRegistry === false) {
      assert.strictEqual(missingPyRes114.needsPackageInstall, false, 'Unpublished 404 package must not prompt install');
    } else {
      assert.strictEqual(missingPyRes114.needsPackageInstall, true, 'Missing package with unknown/available registry must signal needsPackageInstall');
    }

    // Startup crash rollback check (valid runtime command that exits non-zero must roll back)
    var crashRes114 = null;
    for await (var cev114 of toolRegistry.execute('add_mcp_server', {
      name: 'crash_server_114',
      transport: 'stdio',
      command: 'node',
      args: ['-e', 'process.exit(1)']
    }, {})) {
      if (cev114.type === 'tool_result') crashRes114 = cev114;
    }
    assert.ok(crashRes114 && crashRes114.success === false && crashRes114.mcpUpdated === false, 'Failed server startup must roll back without leaving broken entry');

    // remove_mcp_server removes custom server and blocks built-in
    var remBuiltinRes114 = null;
    for await (var rbev114 of toolRegistry.execute('remove_mcp_server', { server_id: 'memory' }, {})) {
      if (rbev114.type === 'tool_result') remBuiltinRes114 = rbev114;
    }
    assert.ok(remBuiltinRes114 && remBuiltinRes114.success === false, 'remove_mcp_server must protect built-in servers');

    var remCustomRes114 = null;
    for await (var rcev114 of toolRegistry.execute('remove_mcp_server', { server_id: addedId114 }, {})) {
      if (rcev114.type === 'tool_result') remCustomRes114 = rcev114;
    }
    assert.ok(remCustomRes114 && remCustomRes114.success === true && remCustomRes114.mcpUpdated === true, 'remove_mcp_server removes custom server');
    assert.strictEqual(toolRegistry.has(discoveredTool114), false, 'Tools must be unregistered after remove_mcp_server');

    // Verify mcpClient does not duplicate CodeRun Tip / stderr on Python missing module failure
    var dupCheckClient114 = createMcpClient({
      name: 'dup_tip_check_114',
      transport: 'stdio',
      command: 'python',
      args: ['-m', 'nonexistent_image_analysis_mcp_xyz_114']
    });
    var dupCheckErrMsg114 = '';
    try {
      await dupCheckClient114.start();
    } catch (dupErr114) {
      dupCheckErrMsg114 = dupErr114 ? dupErr114.message : '';
    } finally {
      dupCheckClient114.stop();
    }
    var tipMatches114 = dupCheckErrMsg114.match(/CodeRun Tip:/g) || [];
    assert.ok(tipMatches114.length <= 1, 'mcpClient error must not duplicate CodeRun Tip (found ' + tipMatches114.length + ')');

    console.log('✓ Vector 114 Passed: Agent add_mcp_server, list_mcp_servers, install_mcp_package, remove_mcp_server, rollback, non-duplicated tip & UI card formatting verified.');
  } finally {
    await mcpManager.removeServer(addedId114).catch(function ignorePostClean114() {});
  }

  // ============================================================================
  // VECTOR 119B: Integrated Browser selectOption Escaped JSON, handleDialog acceptModal & navigatePage Reload
  // ============================================================================
  console.log('\n--- TEST 119B: Browser selectOption Quoted JSON, handleDialog acceptModal & navigatePage Reload ---');
  var browserTools119 = await import('../../src/extension/tools/vscodeBrowserTools.js');
  var prevLmTools119 = vscode91.lm.tools;
  var prevLmInvoke119 = vscode91.lm.invokeTool;
  var browserCalls119 = [];
  vscode91.lm.tools = [
    { name: 'open_browser_page' },
    { name: 'navigate_page' },
    { name: 'read_page' },
    { name: 'handle_dialog' },
    { name: 'run_playwright_code' }
  ];
  vscode91.lm.invokeTool = async function mockBrowser119(name, options) {
    browserCalls119.push({ name: name, input: options && options.input ? Object.assign({}, options.input) : {} });
    if (name === 'run_playwright_code') {
      return 'Result: "{\\"ok\\":true,\\"value\\":\\"b\\",\\"label\\":\\"Option B\\"}"\nPage Title: Tool Demo Page\nSnapshot: - <changed> combobox "Pick:" [ref=e7]: - option "Option B" [selected]';
    }
    if (name === 'handle_dialog') {
      if (!options || !options.input || (typeof options.input.acceptModal !== 'boolean' && !options.input.selectFiles) || Object.prototype.hasOwnProperty.call(options.input, 'action')) {
        throw new Error("Invalid parameters. Either 'selectFiles' or 'acceptModal' must be provided.");
      }
      return 'Handled dialog (acceptModal=' + options.input.acceptModal + ')';
    }
    if (name === 'navigate_page') {
      return 'URL: http://localhost:8899/demo.html\nPage Title: Tool Demo Page';
    }
    return 'ok';
  };

  try {
    await vscodeBrowserMgr.dispose();
    var selOut119 = '';
    var selErr119 = '';
    for await (var sev119 of browserTools119.selectOption({ selector: '#sel', label: 'Option B', pageId: 'p119' }, {})) {
      if (sev119.type === 'result') selOut119 = sev119.result;
      if (sev119.type === 'error') selErr119 = sev119.error;
    }
    assert.strictEqual(selErr119, '', 'selectOption handles quoted/escaped JSON Result string cleanly without false-negative failure');
    assert.ok(selOut119.indexOf('value="b"') !== -1, 'selectOption returns verified selection summary');

    var dlgAcceptOut119 = '';
    var dlgAcceptErr119 = '';
    for await (var daev119 of browserTools119.handleDialog({ action: 'accept', pageId: 'p119' }, {})) {
      if (daev119.type === 'result') dlgAcceptOut119 = daev119.result;
      if (daev119.type === 'error') dlgAcceptErr119 = daev119.error;
    }
    assert.strictEqual(dlgAcceptErr119, '', 'handleDialog converts action=accept into native acceptModal=true without passing action');
    assert.ok(dlgAcceptOut119.indexOf('acceptModal=true') !== -1, 'Native handleDialog receives acceptModal=true');

    var dlgDismissErr119 = '';
    for await (var ddev119 of browserTools119.handleDialog({ action: 'dismiss', promptText: 'no', pageId: 'p119' }, {})) {
      if (ddev119.type === 'error') dlgDismissErr119 = ddev119.error;
    }
    assert.strictEqual(dlgDismissErr119, '', 'handleDialog converts action=dismiss into native acceptModal=false');
    var lastDlgCall119 = browserCalls119[browserCalls119.length - 1];
    assert.strictEqual(lastDlgCall119.input.acceptModal, false, 'dismiss passes acceptModal=false');
    assert.strictEqual(lastDlgCall119.input.promptText, 'no', 'promptText is forwarded cleanly');
    assert.strictEqual(lastDlgCall119.input.action, undefined, 'Unsupported action key is stripped before calling native handleDialog');

    var navReloadOut119 = '';
    var navReloadErr119 = '';
    for await (var nrev119 of browserTools119.navigatePage({ type: 'reload', pageId: 'p119' }, {})) {
      if (nrev119.type === 'result') navReloadOut119 = nrev119.result;
      if (nrev119.type === 'error') navReloadErr119 = nrev119.error;
    }
    assert.strictEqual(navReloadErr119, '', 'navigatePage allows type="reload" when url is omitted');
    assert.ok(navReloadOut119.indexOf('Tool Demo Page') !== -1 || navReloadOut119.indexOf('http://localhost:8899/demo.html') !== -1, 'navigatePage reload succeeds via native manager');
  } finally {
    vscode91.lm.tools = prevLmTools119;
    vscode91.lm.invokeTool = prevLmInvoke119;
    await vscodeBrowserMgr.dispose();
  }
  console.log('✓ Vector 119B Passed: Integrated browser selectOption escaped JSON, handleDialog acceptModal, and navigatePage reload verified.');

  // BUG-05 & BUG-07 Regressions: Isolated MCP config path, corrupt JSON preservation, and aborted addServer on write failure
  var mrBug05 = await import('../../src/extension/repository/mcp/mcpConfigRepo.js');
  var mcCtrlBug05 = await import('../../src/extension/controller/mcp/mcpServerController.js');
  var activeMcpPaths124 = mrBug05.getMcpConfigPaths();
  assert.ok(activeMcpPaths124.configDir.startsWith(ctx.rootDir), 'BUG-07: MCP test config path is strictly isolated under test rootDir');

  var corruptDir124 = path.join(ctx.rootDir, 'mcp_corrupt_124');
  fs.mkdirSync(corruptDir124, { recursive: true });
  var corruptFile124 = path.join(corruptDir124, 'mcp_servers.json');
  fs.writeFileSync(corruptFile124, '{ invalid json !!!', 'utf8');
  mrBug05.setMcpConfigDirOverride(corruptDir124);
  try {
    var corruptReadRes = await mrBug05.readMcpConfigFile();
    assert.strictEqual(corruptReadRes.exists, true);
    assert.strictEqual(corruptReadRes.ok, false, 'BUG-05: Corrupt MCP config reports ok=false rather than empty object');
    assert.strictEqual(corruptReadRes.corrupted, true);

    var overwriteDenied = await mrBug05.writeMcpConfigFile({ servers: { rogue: { id: 'rogue' } } });
    assert.strictEqual(overwriteDenied, false, 'BUG-05: writeMcpConfigFile refuses to overwrite corrupt MCP config');
    assert.strictEqual(fs.readFileSync(corruptFile124, 'utf8'), '{ invalid json !!!', 'BUG-05: Corrupt config bytes remain preserved');

    var addThrownErr = '';
    try {
      await mcpManager.addServer({
        id: 'blocked_add_124',
        name: 'Blocked Add 124',
        transport: 'stdio',
        command: 'node',
        args: [mockServerFile],
        enabled: true
      });
    } catch (addFailErr) {
      addThrownErr = addFailErr ? addFailErr.message : String(addFailErr);
    }
    assert.ok(addThrownErr.indexOf('Failed to save MCP configuration') !== -1, 'BUG-05: addServer throws explicit persistence error instead of starting unsaved server');
    assert.strictEqual(toolRegistry.has('mcp__blocked_add_124__adv_echo'), false, 'BUG-05: Failed persistence aborts before startServer / tool registration');

    var ctrlMsgs124 = [];
    var ctrlWv124 = { postMessage: function postCtrlErr124(m) { ctrlMsgs124.push(m); return Promise.resolve(true); } };
    await mcCtrlBug05.handleAddMcpServer({
      server: { id: 'ctrl_blocked_124', name: 'Ctrl Blocked', transport: 'stdio', command: 'node', args: [mockServerFile], enabled: true }
    }, ctrlWv124);
    assert.ok(ctrlMsgs124.some(function isMcpErr124(m) { return m.type === 'mcpServerError'; }), 'BUG-05: Controller emits mcpServerError when persistence fails');
  } finally {
    mrBug05.setMcpConfigDirOverride(null);
  }
  console.log('✓ BUG-05 & BUG-07 Passed: MCP config isolation, corrupt-file protection, and persistence failure enforcement verified.');
}
