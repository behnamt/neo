// End-to-end tests for NEO's AI tools against a stand-in model server
// (scripts/fake-llm.js): the feature switch, the connection settings in
// Options (kept on this device, the key never in the library), Test
// connection, a request through window.neo.ai, and the AI tab with its Core
// section (read once in the background, edits kept, Refresh). Run with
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
let answer = () => '{"ok":true}';
const CORE = { pov: 'third', povCharacters: ['Ines'], tense: 'past', genre: 'Cozy mystery', style: 'Plain, quiet sentences.' };
const coreAnswer = (req) => {
  const sys = (req.body.messages || [])[0].content || '';
  if (/"style"/.test(sys) && !/"pov"/.test(sys)) return JSON.stringify({ style: 'A newer reading of the style.' });
  return '```json\n' + JSON.stringify(CORE) + '\n```';
};
const coreRequests = () => llm.requests.filter((r) => r.body && r.body.messages && /point of view/.test(r.body.messages[0].content || ''));
const bookDir = () => path.join(lib, fs.readdirSync(lib).find((f) => f.startsWith('book-')));
const aiOnDisk = () => { try { return JSON.parse(fs.readFileSync(path.join(bookDir(), 'ai.json'), 'utf8')); } catch { return null; } };
const until = async (code, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(code)) return true; await tick(100); } throw new Error('timed out waiting for ' + code); };
const clickTab = async (name) => { await js(`document.querySelector('.tab[data-tab="${name}"]').click()`); await tick(300); };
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

test('a prose book shows the AI tab, and Core is read once, in the background', async () => {
  answer = coreAnswer;
  await js(`(async () => {
    const paras = (s) => Array.from({ length: 20 }, () => ({ text: s }));
    await addImportedBooks([{ name: 'The Lantern Year', chapters: [
      { title: 'The Thaw', paras: paras('Ines found the lantern in the ice house, under a sack of salt and a broken oar.') },
      { title: 'Salt Road', paras: paras('The convoy left at dawn, and Ines rode in the last cart with the lantern on her knees.') }
    ] }], library.shelves[0]);
    await openBook(library.shelves[0].bookIds.at(-1));
  })()`);
  await tick(400);
  assert.equal(await js(`document.querySelector('.tab[data-tab="ai"]').hidden`), false);
  assert.equal(coreRequests().length, 0, 'the book opens before anything is sent');
  await until('!!(aiData && aiData.core.detectedAt)');
  assert.equal(coreRequests().length, 1);
  assert.match(coreRequests()[0].body.messages[1].content, /<manuscript>[\s\S]*Ines found the lantern/);
  await tick(800);
  const disk = aiOnDisk();
  assert.equal(disk.core.genre, 'Cozy mystery');
  assert.deepEqual(disk.core.povCharacters, ['Ines']);
});

test('the AI tab shows Core, filled in', async () => {
  await clickTab('ai');
  assert.equal(await js(`document.querySelector('#ai-pane [data-core="pov"]').value`), 'third');
  assert.equal(await js(`document.querySelector('#ai-pane [data-core="tense"]').value`), 'past');
  assert.equal(await js(`document.querySelector('#ai-pane [data-core="genre"]').value`), 'Cozy mystery');
  assert.equal(await js(`document.querySelector('#ai-pane [data-core="povCharacters"]').value`), 'Ines');
  assert.equal(await js(`document.querySelector('#ai-pane [data-core="style"]').value`), 'Plain, quiet sentences.');
  assert.equal(await js(`document.querySelector('#aux-paper #aux-editor').hidden`), true);
  await shot('ai-core');
});

test('reopening the book doesn\'t read Core again', async () => {
  await js(`backToShelf()`);
  await tick(300);
  await js(`openBook(library.shelves[0].bookIds.at(-1))`);
  await tick(3000);
  assert.equal(coreRequests().length, 1);
});

test('an edit is kept, and Refresh asks before replacing an edited style', async () => {
  await clickTab('ai');
  await js(`window.lastModal = () => [...document.querySelectorAll('.modal-backdrop')].at(-1); 0`);
  await js(`(() => { const el = document.querySelector('#ai-pane [data-core="genre"]'); el.value = 'Folk horror'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await js(`(() => { const el = document.querySelector('#ai-pane [data-core="style"]'); el.value = 'My own words.'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await tick(900);
  const disk = aiOnDisk();
  assert.equal(disk.core.genre, 'Folk horror');
  assert.ok(disk.core.edited.genre);
  await js(`document.querySelector('#ai-pane [data-ai-refresh]').click()`);
  await tick(300);
  assert.equal(await js(`!!lastModal().querySelector('.fr-choice')`), true, 'it asks');
  await js(`lastModal().querySelector('.m-cancel').click()`);
  await tick(300);
  assert.equal(await js(`aiData.core.style`), 'My own words.');
  await js(`document.querySelector('#ai-pane [data-ai-refresh]').click()`);
  await tick(300);
  await js(`lastModal().querySelector('.fr-choice').click()`);
  await until(`aiData.core.style === 'A newer reading of the style.'`);
  assert.equal(await js(`aiData.core.genre`), 'Folk horror', 'Refresh touches only the style');
});

test('Core, your instructions, Notes and the Outline go with a request about the book, each in its own section', async () => {
  await js(`(() => { const el = document.querySelector('#ai-pane [data-ai-instructions]'); el.value = 'Use British spelling.'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  answer = () => 'fine';
  await js(`aiAsk({ task: 'Say fine.', paragraphs: aiBookParagraphs().slice(0, 3) })`);
  const user = llm.requests.at(-1).body.messages[1].content;
  assert.match(user, /<core>[\s\S]*Genre: Folk horror[\s\S]*<\/core>/);
  assert.match(user, /<author_instructions>\nUse British spelling\.\n<\/author_instructions>/);
  assert.match(user, /<manuscript>\n\[c1p1\] Ines found/);
  assert.ok(user.indexOf('</core>') < user.indexOf('<manuscript>'));
});

test('a book\'s model this computer lacks gives way to the default, quietly', async () => {
  await js(`window.neo.ai.models()`);
  await js(`aiData.model = 'gone-model'; aiLoadConnection().then(() => renderAiTab())`);
  await tick(300);
  assert.match(await js(`document.querySelector('#ai-pane .ai-note').textContent`), /gone-model isn’t on this computer’s server, so tiny is used/);
  assert.equal(await js(`aiModel().id`), 'tiny');
  await js(`aiData.model = ''; renderAiTab()`);
});

test('the tab keys reach the AI tab, after Darlings', async () => {
  await clickTab('darlings');
  await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', metaKey: ${process.platform === 'darwin'}, ctrlKey: ${process.platform !== 'darwin'}, altKey: true, bubbles: true, cancelable: true }))`);
  await tick(300);
  assert.equal(await js('currentTab'), 'ai');
});

test('a script has no AI tab', async () => {
  await js(`book.format = 'screenplay'; syncAiTab()`);
  assert.equal(await js(`document.querySelector('.tab[data-tab="ai"]').hidden`), true);
  assert.equal(await js('currentTab'), 'manuscript');
  await js(`delete book.format; syncAiTab()`);
});

test('turning the feature off takes the tab away', async () => {
  await js(`setFeature('ai', false)`);
  await tick(300);
  assert.equal(await js(`document.querySelector('.tab[data-tab="ai"]').hidden`), true);
  await js(`setFeature('ai', true)`);
  await tick(300);
  assert.equal(await js(`document.querySelector('.tab[data-tab="ai"]').hidden`), false);
});

async function main() {
  llm = await startFakeLlm({ answer: (req) => answer(req) });
  await app.whenReady();
  let failed = 0;
  try {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    if (process.env.DEBUG) wc.on("console-message", (_e, level, message) => console.log("[page]", message));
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
