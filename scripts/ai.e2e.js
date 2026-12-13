// End-to-end tests for NEO's AI tools against a stand-in model server
// (scripts/fake-llm.js): the feature switch, the connection settings in
// Options (kept on this device, the key never in the library), Test
// connection, and a request through window.neo.ai. Run with
// `npm run test:ai` (OUT=<folder> keeps pictures of the window).

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFakeLlm } = require('./fake-llm.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-ai-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
fs.mkdirSync(lib);
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, pageTheme: 'night', features: {},
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
let llm;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const settingsOnDisk = () => { try { return JSON.parse(fs.readFileSync(path.join(tmp, 'app', 'settings.json'), 'utf8')); } catch { return {}; } };
const libraryText = () => fs.readFileSync(path.join(lib, 'library.json'), 'utf8');
const shot = async (name) => {
  if (!process.env.OUT) return;
  fs.mkdirSync(process.env.OUT, { recursive: true });
  const img = await wc.capturePage();
  fs.writeFileSync(path.join(process.env.OUT, name + '.png'), img.toPNG());
};
const openOpts = async () => { wc.send('menu', { type: 'options' }); await tick(400); };
const closeOpts = async () => { await js(`document.querySelector('.options-modal .m-ok').click()`); await tick(200); };
const setField = (field, value) => js(`(() => {
  const el = document.querySelector('.options-modal [data-ai="${field}"]');
  el.value = ${JSON.stringify(value)};
  el.dispatchEvent(new Event('change', { bubbles: true }));
})()`);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('with the feature off, Options has no AI section', async () => {
  await openOpts();
  assert.equal(await js(`!!document.querySelector('.options-modal [data-opt="feature:ai"]')`), true);
  assert.equal(await js(`!!document.querySelector('.options-modal .opt-ai')`), false);
});

test('turning AI tools on shows the connection settings', async () => {
  await js(`document.querySelector('.options-modal [data-opt="feature:ai"]').click()`);
  await tick(600);
  assert.equal(await js(`!!document.querySelector('.options-modal .opt-ai')`), true);
  assert.equal(await js(`document.querySelector('.options-modal [data-ai="protocol"]').value`), 'openai');
  assert.equal(await js(`document.querySelector('.options-modal [data-ai="maxContext"]').value`), '256');
  assert.equal(JSON.parse(libraryText()).features.ai, true);
});

test('a public address over plain http is refused', async () => {
  await setField('url', 'http://example.com:8080');
  await tick(200);
  assert.match(await js(`document.querySelector('.opt-ai-status').textContent`), /https/);
  assert.notEqual(settingsOnDisk().ai && settingsOnDisk().ai.url, 'http://example.com:8080');
});

test('the endpoint, key and max context stay on this device', async () => {
  await setField('url', llm.url);
  await setField('key', 'sk-local-secret');
  await setField('maxContext', '32');
  await tick(300);
  const s = settingsOnDisk().ai;
  assert.equal(s.url, llm.url);
  assert.equal(s.maxContext, 32000);
  assert.ok(!libraryText().includes('sk-local-secret'), 'no key in the library');
  assert.ok(!JSON.stringify(s).includes('sk-local-secret'), 'no key in settings.json');
  const secrets = fs.readFileSync(path.join(tmp, 'app', 'secrets.json'), 'utf8');
  assert.ok(secrets.includes('"ai"'));
  assert.equal(await js(`document.querySelector('.options-modal [data-ai="key"]').placeholder`), 'Saved');
});

test('Test connection lists the models and picks a default', async () => {
  await js(`document.querySelector('.options-modal [data-ai-test]').click()`);
  await tick(600);
  assert.match(await js(`document.querySelector('.opt-ai-status').textContent`), /Connected\. 2 models/);
  const opts = await js(`[...document.querySelectorAll('.options-modal [data-ai="defaultModel"] option')].map((o) => o.value)`);
  assert.deepEqual(opts, ['big', 'tiny']);
  assert.equal(llm.requests.at(-1).headers.authorization, 'Bearer sk-local-secret');
  await js(`document.querySelector('.options-modal .opt-ai').scrollIntoView()`);
  await tick(100);
  await shot('options-ai');
});

test('a model that holds less than the cap lowers it', async () => {
  await setField('defaultModel', 'tiny');
  await tick(300);
  assert.match(await js(`document.querySelector('.opt-ai-ctx-note').textContent`), /tiny holds 8K/);
  const s = await js('window.neo.ai.settings()');
  assert.equal(s.effectiveMaxContext, 8192);
  await closeOpts();
});

test('a request goes out through window.neo.ai, with the default model', async () => {
  const r = await js(`window.neo.ai.complete({ system: 'Be brief.', user: 'Hello', tag: 'b1' })`);
  assert.equal(r.text, '{"ok":true}');
  const sent = llm.requests.at(-1);
  assert.equal(sent.body.model, 'tiny');
  assert.equal(sent.body.messages[0].content, 'Be brief.');
});

test('a book\'s requests can be called off together', async () => {
  const slow = await startFakeLlm({ delayMs: 2000 });
  try {
    await js(`window.neo.ai.setSettings({ url: ${JSON.stringify(slow.url)} })`);
    const p = js(`window.neo.ai.complete({ model: 'm', user: 'slow', tag: 'book-x' })`);
    await tick(200);
    await js(`window.neo.ai.cancel('book-x')`);
    const r = await p;
    assert.equal(r.cancelled, true);
  } finally {
    await slow.close();
    await js(`window.neo.ai.setSettings({ url: ${JSON.stringify(llm.url)} })`);
  }
});

async function main() {
  llm = await startFakeLlm();
  await app.whenReady();
  let failed = 0;
  try {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    while (!(await js(`typeof library !== 'undefined' && !!library && !!library.features`).catch(() => false))) await tick(50);
    await tick(300);
    await js(`document.getElementById('firstrun').hidden = true`);
    win.focus();
    for (const t of tests) {
      try {
        await t.fn();
        console.log('ok   ' + t.name);
      } catch (err) {
        failed++;
        console.log('FAIL ' + t.name + '\n     ' + String(err.message).replace(/\n/g, '\n     '));
      }
    }
    console.log(`\n${tests.length - failed} passed, ${failed} failed`);
  } catch (err) {
    failed++;
    console.error(err);
  } finally {
    await llm.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(failed ? 1 : 0);
  }
}
main();
