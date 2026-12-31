import * as path from 'node:path';
import * as search from '../../tools/search/findInFiles.js';
import * as modes from '../../tools/permissionModes.js';
import * as state from './cdpState.js';
import * as driver from './responsive.js';
import * as vs from 'vscode';

// Executed only on explicit user selection. No input values, URLs or HTML.
export function picker() {
  function start(resolve) {
    var overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;outline:2px solid #0099ff;background:#0099ff22';
    document.documentElement.appendChild(overlay);
    function move(e) {
      var box = e.target.getBoundingClientRect();
      Object.assign(overlay.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px' });
    }
    function close(result) {
      overlay.remove();
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('click', pick, true);
      window.removeEventListener('keydown', escape, true);
      clearTimeout(timer);
      resolve(result);
    }
    function escape(e) { if (e.key === 'Escape') close(null); }
    function componentInfo(element) {
      var sources = [];
      var seen = new Set();
      function add(framework, name, file, line) {
        var clean = typeof name === 'string' && /^[\w$.-]+$/.test(name) ? name : '';
        var source = typeof file === 'string' ? file.split(/[?#]/)[0].replaceAll('\\', '/') : '';
        if (!clean && !source) return;
        var id = JSON.stringify([framework, clean, source, line]);
        if (seen.has(id)) return;
        seen.add(id);
        sources.push({ framework, name: clean, file: source, line: Number.isSafeInteger(line) && line > 0 ? line : undefined });
      }
      for (var node = element; node; node = node.parentElement || node.getRootNode()?.host) {
        try {
          var vue = node.__vueParentComponent?.type || node.__vue__?.$options;
          if (vue) add('Vue', vue.name || vue.__name, vue.__file);
          var angular = window.ng?.getOwningComponent?.(node);
          if (angular) add('Angular', angular.constructor?.name);
          var svelte = node.__svelte_meta?.loc;
          if (svelte) add('Svelte', '', svelte.file, svelte.line);
          var meta = node.getAttribute('data-source') || node.getAttribute('data-v-inspector');
          var location = meta && /^(.+\.[\w]+):(\d+)(?::\d+)?$/.exec(meta);
          if (location) add('DOM', '', location[1], Number(location[2]));
          for (var key of Object.getOwnPropertyNames(node)) {
            if (!key.startsWith("__reactFiber$") && !key.startsWith("__reactInternalInstance$")) continue;
            var visited = new Set();
            for (var fiber = node[key]; fiber && !visited.has(fiber); fiber = fiber.return) {
              visited.add(fiber);
              var type = fiber.type;
              var debug = fiber._debugSource;
              add('React', type?.displayName || type?.name, debug?.fileName, debug?.lineNumber);
            }
          }
        } catch { continue; }
        if (sources.length) break;
      }
      return sources;
    }
    function pick(e) {
      e.preventDefault();
      e.stopImmediatePropagation();
      var node = e.composedPath?.()[0] || e.target;
      var style = getComputedStyle(node);
      var segments = [];
      for (var el = node; el?.parentElement; el = el.parentElement) {
        if (el.id) { segments.unshift('#' + CSS.escape(el.id)); break; }
        segments.unshift(el.localName + ':nth-child(' + (Array.from(el.parentElement.children).indexOf(el) + 1) + ')');
      }
      close({ components: componentInfo(node), id: node.id, selector: segments.join(' > '), tag: node.localName, classes: Array.from(node.classList),
        parent: node.parentElement?.localName, bounds: node.getBoundingClientRect().toJSON(),
        display: style.display, color: style.color, background: style.backgroundColor, font: style.font,
        margin: style.margin, padding: style.padding });
    }
    function expire() { close(null); }
    var timer = setTimeout(expire, 60000);
    window.addEventListener('mousemove', move, true);
    window.addEventListener('click', pick, true);
    window.addEventListener('keydown', escape, true);
  }
  return new Promise(start);
}

export async function candidates(observation, workspace, sessionId) {
  var files = new Map();
  var mode = modes.getPermissionMode(sessionId);
  if (!workspace || !mode || modes.toolPolicy(sessionId, 'find_in_files', {}, workspace) !== 'allow') return [];
  var terms = new Set([observation.id, ...observation.classes]);
  for (var component of observation.components || []) {
    if (component.name) terms.add(component.name);
    var local = component.file.replace(/^webpack:\/\/[^/]*\//, '').replace(/^file:\/\/\//, process.platform === 'win32' ? '' : '/');
    var relative = path.isAbsolute(local) ? path.relative(workspace, local) : path.normalize(local);
    if (!local || relative.startsWith('..') || path.isAbsolute(relative) || !modes.ordinaryPath(workspace, relative, false)) continue;
    try {
      var file = vs.Uri.file(path.join(workspace, relative));
      var stat = await vs.workspace.fs.stat(file);
      if (stat.type === vs.FileType.File) files.set(relative, { file: relative, matches: [], source: component.framework, line: component.line });
    } catch { continue; }
  }
  for (var query of terms) {
    if (!query || !/^[\w-]+$/.test(query)) continue;
    for await (var event of search.findInFilesTool({ query }, { workspace, sessionId })) {
      for (var match of event.results || []) {
        if (!/\.(?:html?|js|jsx|tsx?|css|scss|vue|svelte|astro)$/i.test(match.path)) continue;
        var row = files.get(match.path) || { file: match.path, matches: [] };
        row.matches.push(query);
        files.set(match.path, row);
      }
    }
  }
  function rank(a, b) { return Number(Boolean(b.source)) - Number(Boolean(a.source)) || b.matches.length - a.matches.length || a.file.localeCompare(b.file); }
  return Array.from(files.values()).sort(rank);
}

export async function select(workspace, sessionId) {
  var page = state.getPageStateOrThrow();
  if (state.getCdpState().headless) throw new Error('Disable coderun.browserHeadless and restart the CodeRun browser to pick an element.');
  vs.window.showInformationMessage('Click an element in the active CodeRun CDP browser. Escape cancels selection.');
  var navigation = page.navigation;
  var selected = await driver.evaluate(page, picker, 65000);
  if (!selected) return;
  var sources = await candidates(selected, workspace, sessionId);
  if (state.getPageStateOrThrow() !== page || navigation !== page.navigation) throw new Error('Page changed during selection.');
  for (var component of selected.components || []) component.file = path.basename(component.file);
  return { pageId: page.id, observation: selected, sourceCandidates: sources, guidance: 'Framework locations reflect development metadata. Text matches are uncertain. Recheck selector and sources before editing. Verify the rendered result afterward.' };
}
