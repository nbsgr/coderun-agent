// Isolated local fixture. Uses only the project's separate headless browser.
import * as assert from 'node:assert/strict';
import * as page from '../../src/extension/manager/browser/cdpPageManager.js';
import * as state from '../../src/extension/manager/browser/cdpState.js';
import * as life from '../../src/extension/manager/browser/cdpLifecycle.js';
import * as layout from '../../src/extension/manager/browser/responsive.js';
import * as picker from '../../src/extension/manager/browser/elementPicker.js';

function fixture() {
  document.body.innerHTML = '<button id="save" style="width:600px">Save</button><input type="password" value="never attach">';
  var style = document.createElement('style');
  style.textContent = '@media (max-width: 600px) { button { color:red; } } @media (48em <= width < 1024px) { body {margin:0} }';
  document.head.appendChild(style);
  document.getElementById('save').__reactFiber$fixture = { type: { displayName: 'SaveButton' }, _debugSource: { fileName: 'src/SaveButton.tsx', lineNumber: 12 } };
  return innerWidth;
}

function width() { return innerWidth; }

function click() {
  var button = document.getElementById('save');
  button.click();
  return document.querySelectorAll('body > button').length;
}

async function main() {
  try {
    var opened = await page.openPage('about:blank', true, { headless: true });
    var target = state.getPageStateOrThrow(opened.pageId);
    var original = await layout.evaluate(target, fixture);
    for await (var automatic of layout.check({ pageId: opened.pageId }, {})) {
      assert.deepEqual(automatic.browserAssertion.discovery.widths, [599,600,601,767,768,769,1023,1024,1025]);
      assert.equal(automatic.browserAssertion.viewports.length, 10);
    }
    assert.equal(await layout.evaluate(target, width), original);
    var request = { pageId: opened.pageId, viewports: [{ width: 390, height: 844 }, { width: 1280, height: 720 }] };
    for await (var result of layout.check(request, {})) {
      assert.equal(result.browserAssertion.status, 'failed', result.message);
      assert.equal(result.browserAssertion.viewports[0].status, 'failed');
      assert.equal(result.browserAssertion.viewports[1].status, 'passed');
      assert.ok(Array.isArray(result.browserAssertion.viewports[0].failedRequests));
      assert.ok(result.browserAssertion.viewports[0].risks.length);
    }
    assert.equal(await layout.evaluate(target, width), original);
    var invalid = { ...request, viewports: [request.viewports[0], { width: -1, height: 1 }] };
    for await (var error of layout.check(invalid, {})) assert.equal(error.success, false);
    assert.equal(await layout.evaluate(target, width), original);
    for await (var cancelled of layout.check(request, { signal: { aborted: true } })) assert.equal(cancelled.cancelled, true);
    assert.equal(await layout.evaluate(target, width), original);
    var pending = layout.evaluate(target, picker.picker);
    await layout.evaluate(target, click);
    var selected = await pending;
    assert.equal(selected.selector, '#save');
    assert.equal(selected.components[0].name, 'SaveButton');
    assert.equal(selected.components[0].line, 12);
    assert.doesNotMatch(JSON.stringify(selected), /never attach/);
    console.log('PASS responsive layout, restoration and CDP element selection');
  } finally { await life.disposeBrowser(); }
}

await main();
