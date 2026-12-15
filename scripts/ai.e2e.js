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

// The stand-in reads the paragraphs it is sent: Ines in every one, and
// Brannock where he is written in, called Old Bran
const charAnswer = (req) => {
  const sys = req.body.messages[0].content;
  const user = req.body.messages[1].content;
  if (/numbered list of characters/.test(sys)) {
    const lines = user.split('\n');
    const n = (re) => lines.findIndex((l) => re.test(l)) + 1;
    const groups = [];
    if (n(/^\d+\. Bran$/) && n(/Brannock/)) groups.push([n(/Brannock/), n(/^\d+\. Bran$/)]);
    if (n(/^\d+\. Ines$/) && n(/Inés/)) groups.push([n(/^\d+\. Ines$/), n(/Inés/)]);
    return JSON.stringify({ groups });
  }
  if (!/keep track of the characters/.test(sys)) return coreAnswer(req);
  const prose = (user.split('<manuscript>')[1] || '');
  const out = [];
  if (/Ines/.test(prose)) out.push({ name: 'Ines', otherNames: [], personality: 'Patient and watchful.' + (/convoy/.test(prose) ? ' She keeps her own counsel on the road.' : '') });
  if (/Brannock/.test(prose)) out.push({ name: 'Brannock', otherNames: ['Old Bran'], personality: 'A gruff ferryman.' });
  if (/the boy Bran /.test(prose)) out.push({ name: 'Bran', otherNames: [], personality: 'Loud.' });
  if (/Inés/.test(prose)) out.push({ name: 'Inés', otherNames: [], personality: 'Restless.' });
  return JSON.stringify({ characters: out });
};
const scanRequests = () => llm.requests.filter((r) => r.body && r.body.messages && /keep track of the characters/.test(r.body.messages[0].content));
const section = async (name) => { await js(`document.querySelector('#ai-pane [data-ai-section="${name}"]').click()`); await tick(200); };
const detect = async () => { await js(`document.querySelector('#ai-pane .ai-detect').click()`); await until(`!aiScanning.characters`, 15000); await tick(200); };
const addParagraph = (chapter, text) => js(`(() => {
  const body = document.querySelectorAll('.chapter-body')[${chapter}];
  body.insertAdjacentHTML('beforeend', '<p>' + ${JSON.stringify(text)} + '</p>');
  const id = body.closest('.chapter').dataset.id;
  chapterHTML[id] = captureBody(body);
  scheduleChapterSave(id);
})()`);

test('Detect characters reads the whole book the first time, in batches that fit', async () => {
  answer = charAnswer;
  await js(`window.neo.ai.setSettings({ maxContext: 5000 }).then(() => aiLoadConnection())`);
  await clickTab('ai');
  await section('characters');
  assert.match(await js(`document.querySelector('#ai-pane .ai-empty').textContent`), /No characters yet/);
  await detect();
  const sent = scanRequests();
  assert.ok(sent.length >= 2, 'more than one batch: ' + sent.length);
  const ids = sent.flatMap((r) => [...r.body.messages[1].content.split('<manuscript>')[1].matchAll(/\[(c\d+p\d+)\]/g)].map((m) => m[1]));
  assert.equal(ids.length, 40, 'every paragraph once');
  assert.equal(new Set(ids).size, 40);
  for (const r of sent) assert.match(r.body.messages[1].content, /<core>/, 'Core goes with every batch');
  const names = await js(`aiData.characters.items.map((c) => c.name)`);
  assert.deepEqual(names, ['Ines'], 'the same character from every batch is one entry');
  assert.match(await js(`document.querySelector('#ai-pane .ai-detail [data-f="personality"]').value`), /Patient and watchful/);
  assert.match(await js(`document.querySelector('#ai-pane .ai-meta').textContent`), /First appears in Chapter 1/);
  await tick(800);
  const disk = aiOnDisk();
  assert.equal(disk.characters.items.length, 1);
  assert.equal(Object.keys(disk.characters.scanMark).length, 2, 'a scan mark for each chapter');
});

test('nothing changed: nothing is sent', async () => {
  const before = scanRequests().length;
  await detect();
  assert.equal(scanRequests().length, before);
  assert.match(await js(`document.querySelector('#ai-pane .ai-status').textContent`), /Nothing new/);
});

test('a later scan sends only the changed paragraphs, with what is known', async () => {
  const before = scanRequests().length;
  await addParagraph(1, 'Brannock, whom the river towns called Old Bran, took their fare without a word.');
  await detect();
  const sent = scanRequests().slice(before);
  assert.equal(sent.length, 1);
  const user = sent[0].body.messages[1].content;
  assert.match(user, /<known>\n- Ines: Patient and watchful/);
  const prose = user.split('<manuscript>')[1];
  assert.equal([...prose.matchAll(/\[c\d+p\d+\]/g)].length, 1, 'just the new paragraph');
  assert.match(prose, /Brannock/);
  assert.deepEqual(await js(`aiData.characters.items.map((c) => c.name).sort()`), ['Brannock', 'Ines']);
  assert.deepEqual(await js(`aiData.characters.items.find((c) => c.name === 'Brannock').otherNames`), ['Old Bran']);
});

test('the list: one entry on the left, its details on the right', async () => {
  await js(`document.querySelector('#ai-pane .ai-list li[data-id="' + aiData.characters.items.find((c) => c.name === 'Brannock').id + '"]').click()`);
  await tick(200);
  assert.equal(await js(`document.querySelector('#ai-pane .ai-detail [data-f="name"]').value`), 'Brannock');
  assert.equal(await js(`document.querySelector('#ai-pane .ai-detail [data-f="otherNames"]').value`), 'Old Bran');
  assert.match(await js(`document.querySelector('#ai-pane .ai-meta').textContent`), /First appears in Chapter 2/);
  await shot('ai-characters');
});

test('an entry the writer edited keeps their words; the scan\'s news waits as a suggestion', async () => {
  await js(`(() => { const ines = aiData.characters.items.find((c) => c.name === 'Ines'); aiPicked.characters = ines.id; renderAiTab(); })()`);
  await tick(100);
  await js(`(() => { const el = document.querySelector('#ai-pane .ai-detail [data-f="personality"]'); el.value = 'Mine: stubborn.'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await addParagraph(0, 'Ines watched the convoy go, and said nothing.');
  await detect();
  const ines = await js(`aiData.characters.items.find((c) => c.name === 'Ines')`);
  assert.equal(ines.personality, 'Mine: stubborn.');
  assert.match(ines.suggestion.personality, /keeps her own counsel/);
  await js(`document.querySelector('#ai-pane .ai-suggestion [data-act="accept"]').click()`);
  await tick(200);
  assert.match(await js(`aiData.characters.items.find((c) => c.name === 'Ines').personality`), /keeps her own counsel/);
  assert.equal(await js(`aiData.characters.items.find((c) => c.name === 'Ines').suggestion`), null);
});

test('one short merge call groups the same character under another name', async () => {
  await addParagraph(1, 'Later the boy Bran came back for the oar.');
  await addParagraph(1, 'At the inn they called her Inés, and she let them.');
  await detect();
  const merges = llm.requests.filter((r) => r.body && r.body.messages && /numbered list of characters/.test(r.body.messages[0].content));
  assert.ok(merges.length >= 1);
  assert.doesNotMatch(merges.at(-1).body.messages[1].content, /Patient|gruff/, 'names only, no prose');
  const items = await js(`aiData.characters.items.map((c) => [c.name, c.otherNames, !!c.conflict])`);
  assert.equal(items.length, 2, JSON.stringify(items));
  assert.ok(items.find(([n]) => n === 'Brannock')[1].includes('Bran'));
});

test('two listed entries that may be one get a conflict mark; the writer merges them', async () => {
  await js(`aiData.characters.items.push({ id: 'ch-dup', name: 'Ines', otherNames: [], personality: 'Another reading.', notes: '', editedAt: null, suggestion: null, conflict: false, gone: false }); aiMergeFindings('characters', [{ name: 'Nobody', personality: 'x' }], 5).then(() => renderAiTab())`);
  await tick(600);
  const marks = await js(`aiData.characters.items.filter((c) => c.name === 'Ines').map((c) => c.conflict)`);
  assert.deepEqual(marks, [true, true]);
  assert.equal(await js(`document.querySelectorAll('#ai-pane .ai-list .ai-conflict').length`), 2);
  await js(`aiPicked.characters = 'ch-dup'; renderAiTab()`);
  await tick(100);
  const into = await js(`aiData.characters.items.find((c) => c.name === 'Ines' && c.id !== 'ch-dup').id`);
  await js(`(() => { const s = document.querySelector('#ai-pane .ai-detail [data-act="merge"]'); s.value = ${JSON.stringify(into)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await tick(200);
  const ines = await js(`aiData.characters.items.filter((c) => c.name === 'Ines')`);
  assert.equal(ines.length, 1);
  assert.equal(ines[0].conflict, false);
  assert.match(ines[0].personality, /Another reading/);
  await js(`aiData.characters.items = aiData.characters.items.filter((c) => c.name !== 'Nobody'); renderAiTab()`);
});

test('a character who leaves the text stays, marked, until the writer deletes them', async () => {
  await js(`(() => {
    for (const body of document.querySelectorAll('.chapter-body')) for (const p of [...body.querySelectorAll('p')]) if (/Brannock|Bran /.test(p.textContent)) p.remove();
    for (const body of document.querySelectorAll('.chapter-body')) { const id = body.closest('.chapter').dataset.id; chapterHTML[id] = captureBody(body); scheduleChapterSave(id); }
  })()`);
  await detect();
  const bran = await js(`aiData.characters.items.find((c) => c.name === 'Brannock')`);
  assert.equal(bran.gone, true);
  assert.equal(await js(`document.querySelector('#ai-pane .ai-list li.gone .ai-name').textContent`), 'Brannock');
  await js(`aiPicked.characters = ${JSON.stringify(bran.id)}; renderAiTab()`);
  await tick(100);
  await js(`document.querySelector('#ai-pane .ai-detail [data-act="delete"]').click()`);
  await tick(300);
  await js(`lastModal().querySelector('.fr-choice').click()`);
  await tick(300);
  assert.equal(await js(`aiData.characters.items.some((c) => c.name === 'Brannock')`), false);
  await js(`window.neo.ai.setSettings({ maxContext: 0 }).then(() => aiLoadConnection())`);
});

test('Locations work the same way: their own list, read from the book, with the chapters they are in', async () => {
  const prev = answer;
  answer = (req) => {
    const sys = req.body.messages[0].content;
    if (/numbered list of locations/.test(sys)) return '{"groups":[]}';
    if (!/keep track of the places/.test(sys)) return prev(req);
    const prose = req.body.messages[1].content.split('<manuscript>')[1] || '';
    const out = [];
    if (/ice house/.test(prose)) out.push({ name: 'the ice house', otherNames: [], description: 'Cold and dark, where the lantern was found.' });
    if (/convoy/.test(prose)) out.push({ name: 'The last cart', otherNames: ['the cart'], description: 'The rocking cart at the back of the convoy.' });
    return JSON.stringify({ locations: out });
  };
  await section('locations');
  assert.match(await js(`document.querySelector('#ai-pane .ai-detect').textContent`), /Detect locations/);
  await js(`document.querySelector('#ai-pane .ai-detect').click()`);
  await until(`!aiScanning.locations && !!(aiData.locations && aiData.locations.scannedAt)`, 15000);
  await tick(200);
  const items = await js(`aiData.locations.items.map((l) => [l.name, l.chapters.length])`);
  assert.deepEqual(items.sort(), [['The last cart', 1], ['the ice house', 1]]);
  assert.match(await js(`document.querySelector('#ai-pane .ai-detail [data-f="description"]').value`), /convoy|lantern/);
  assert.match(await js(`document.querySelector('#ai-pane .ai-meta').textContent`), /^In Chapter 1/);
  assert.deepEqual(await js(`aiData.characters.items.map((c) => c.name)`), ['Ines'], 'Characters are untouched');
  await shot('ai-locations');
  answer = prev;
});

const isScan = (r) => r.body && r.body.messages && /these four keys/.test(r.body.messages[0].content || '');
const isCreative = (r) => r.body && r.body.messages && /keep their book moving/.test(r.body.messages[0].content || '');
let ideaRound = 0;
const scanAnswer = (prev) => (req) => {
  const sys = req.body.messages[0].content;
  if (/numbered list of/.test(sys)) return '{"groups":[]}';
  const prose = req.body.messages[1].content.split('<manuscript>')[1] || '';
  if (/these four keys/.test(sys)) {
    return JSON.stringify({
      characters: /Odile/.test(prose) ? [{ name: 'Odile', otherNames: [], personality: 'Brisk; owns the mill.' }] : [],
      locations: /mill/.test(prose) ? [{ name: 'the mill', otherNames: [], description: 'A loud mill by the river.' }] : [],
      ideas: ['Let the mill’s noise hide a conversation.'],
      considerations: ['Who pays for the convoy?']
    });
  }
  if (/keep their book moving/.test(sys)) {
    ideaRound++;
    return JSON.stringify({ ideas: ['Idea A' + ideaRound, 'Idea B' + ideaRound, 'Keep me'], considerations: ['Consider ' + ideaRound] });
  }
  return prev(req);
};

test('the background scan waits for writing, a quiet moment and the interval', async () => {
  await js(`aiWrittenSince = false; aiLastScanAt = Date.now()`);
  assert.equal(await js(`aiScanDue(Date.now() + 16 * 60000)`), false, 'nothing written here');
  await js(`document.querySelectorAll('.chapter-body')[1].dispatchEvent(new Event('input', { bubbles: true }))`);
  assert.equal(await js(`aiScanDue(Date.now() + 2000)`), false, 'mid-keystroke, and too soon');
  assert.equal(await js(`aiScanDue(Date.now() + 16 * 60000)`), true);
  await js(`library.aiScanMinutes = 0`);
  assert.equal(await js(`aiScanDue(Date.now() + 16 * 60000)`), false, '0 turns it off');
  await js(`delete library.aiScanMinutes`);
});

test('one background request reads the changed chapter for characters, locations, ideas and things to consider', async () => {
  const prev = answer;
  answer = scanAnswer(prev);
  await addParagraph(1, 'Odile shouted over the clatter of the mill.');
  await tick(1000);
  const before = llm.requests.length;
  await js(`aiBackgroundScan()`);
  await until(`!aiBgRunning`, 15000);
  const sent = llm.requests.slice(before).filter(isScan);
  assert.equal(sent.length, 1, 'one combined request');
  const prose = sent[0].body.messages[1].content.split('<manuscript>')[1];
  assert.match(prose, /\[c2p\d+\] Odile/);
  assert.doesNotMatch(prose, /\[c1p/, 'only the chapter that changed');
  assert.match(sent[0].body.messages[1].content, /<known>[\s\S]*Ines/);
  assert.ok(await js(`aiData.characters.items.some((c) => c.name === 'Odile')`));
  assert.ok(await js(`aiData.locations.items.some((c) => c.name === 'the mill')`));
  assert.deepEqual(await js(`aiData.creative.ideas.map((i) => i.text)`), ['Let the mill’s noise hide a conversation.']);
  assert.equal(await js(`aiFreshParagraphs('characters', aiBookParagraphs()).length`), 0, 'the scan mark moved');
  const n = llm.requests.length;
  await js(`aiWrittenSince = true; aiBackgroundScan()`);
  await until(`!aiBgRunning`);
  assert.equal(llm.requests.length, n, 'nothing new, no request');
  answer = prev;
});

test('Creative: Get things moving, pin and dismiss', async () => {
  const prev = answer;
  answer = scanAnswer(prev);
  await section('creative');
  assert.match(await js(`document.querySelector('#ai-pane .ai-detect').textContent`), /Get things moving/);
  await js(`document.querySelector('#ai-pane .ai-detect').click()`);
  await until(`!aiCreativeRunning`, 15000);
  await tick(100);
  const req = llm.requests.filter(isCreative).pop();
  assert.match(req.body.messages[1].content, /<core>/);
  assert.deepEqual(await js(`aiData.creative.ideas.map((i) => i.text)`), ['Idea A1', 'Idea B1', 'Keep me', 'Let the mill’s noise hide a conversation.'], 'new ones join what was there');
  const card = (text) => `[...document.querySelectorAll('#ai-pane .ai-card')].find((c) => c.querySelector('p').textContent === ${JSON.stringify(text)})`;
  await js(`${card('Keep me')}.querySelector('[data-act="pin"]').click()`);
  await tick(100);
  await js(`${card('Idea B1')}.querySelector('[data-act="dismiss"]').click()`);
  await tick(100);
  await shot('ai-creative');
  ideaRound = 0; // the same ideas come back
  await js(`document.querySelector('#ai-pane .ai-detect').click()`);
  await until(`!aiCreativeRunning`, 15000);
  const ideas = await js(`aiData.creative.ideas.map((i) => i.text + (i.pinned ? '*' : ''))`);
  assert.deepEqual(ideas, ['Idea A1', 'Keep me*', 'Let the mill’s noise hide a conversation.'], 'nothing cleared, nothing twice, the dismissed one stays away');
  assert.match(llm.requests.filter(isCreative).pop().body.messages[1].content, /Not wanted:\n- Idea B1/);
  answer = prev;
});

test('the caret beside Get things moving: what changed, or the whole book; new ideas join the old', async () => {
  const prev = answer;
  answer = scanAnswer(prev);
  const proseOf = () => llm.requests.filter(isCreative).pop().body.messages[1].content.split('<manuscript>')[1];
  const choose = async (label) => {
    await js(`document.querySelector('#ai-pane .ai-detect-more').click()`);
    await until(`!!document.querySelector('.pop-menu')`);
    await tick(200);
    if (label === 'The whole book') await shot('ai-creative-menu');
    await js(`[...document.querySelectorAll('.pop-menu button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
    await until(`aiCreativeRunning`).catch(() => {});
    await until(`!aiCreativeRunning`, 15000);
    await tick(100);
  };
  ideaRound = 10;
  const had = await js(`aiData.creative.ideas.map((i) => i.text)`);
  await addParagraph(0, 'A lamp went out across the valley.');
  await choose('What changed since the last read');
  assert.match(proseOf(), /A lamp went out/);
  assert.doesNotMatch(proseOf(), /\[c2p/, 'only the chapter written in');
  await choose('The whole book');
  assert.match(proseOf(), /\[c1p1\]/);
  assert.match(proseOf(), /\[c2p1\]/);
  const now = await js(`aiData.creative.ideas.map((i) => i.text)`);
  for (const text of [...had, 'Idea A11', 'Idea A12']) assert.ok(now.includes(text), text + ' is still there');
  // a book longer than the cap: a sample from start to end, within the cap
  await js(`window.neo.ai.setSettings({ maxContext: 1800 }).then(() => aiLoadConnection()).then(() => renderAiTab())`);
  await choose('The whole book');
  const ids = [...proseOf().matchAll(/\[(c\d+p\d+)\]/g)].map((m) => m[1]);
  const total = await js(`aiBookParagraphs().length`);
  assert.ok(ids.length > 0 && ids.length < total, ids.length + ' of ' + total);
  assert.equal(ids[0], 'c1p1');
  assert.ok(ids.some((id) => id.startsWith('c2')), 'the sample reaches the second chapter');
  await js(`window.neo.ai.setSettings({ maxContext: 0 }).then(() => aiLoadConnection())`);
  answer = prev;
});

test('another device’s ai.json is merged in, not written over', async () => {
  await tick(1000);
  const disk = aiOnDisk();
  const later = new Date(Date.now() + 60000).toISOString();
  disk.characters.items.push({ id: 'ch-other', name: 'Pell', otherNames: [], personality: 'From the other device.', updatedAt: later });
  disk.instructions = 'Written on the phone.';
  disk.at = { ...(disk.at || {}), instructions: later };
  fs.writeFileSync(path.join(bookDir(), 'ai.json'), JSON.stringify(disk));
  await js(`(() => { const it = aiCreative().ideas.find((i) => i.text === 'Keep me'); it.pinned = false; it.at = new Date().toISOString(); aiSave(); })()`);
  await js(`aiSyncFromDisk()`);
  await tick(1200);
  assert.ok(await js(`aiData.characters.items.some((c) => c.name === 'Pell')`));
  assert.equal(await js(`aiData.instructions`), 'Written on the phone.');
  const after = aiOnDisk();
  assert.ok(after.characters.items.some((c) => c.name === 'Pell'), 'the other device’s character');
  assert.ok(after.characters.items.some((c) => c.name === 'Odile'), 'and this one’s');
  assert.equal(after.creative.ideas.find((i) => i.text === 'Keep me').pinned, false, 'this device’s newer change too');
});

test('Options sets how often new pages are read, in the library', async () => {
  await openOpts();
  assert.equal(await js(`document.querySelector('.options-modal [data-ai="scanMinutes"]').value`), '15');
  await setField('scanMinutes', '30');
  await tick(400);
  assert.equal(JSON.parse(libraryText()).aiScanMinutes, 30);
  await closeOpts();
});

test('the AI tab reads well on every page theme, and the keyboard reaches its controls', async () => {
  await clickTab('ai');
  await section('characters');
  for (const theme of ['paper', 'light', 'night']) {
    wc.send('menu', { type: 'pageTheme', value: theme });
    await tick(400);
    const c = await js(`(() => { const a = getComputedStyle(document.querySelector('#ai-pane .ai-name')); const b = getComputedStyle(document.querySelector('#aux-paper')); return [a.color, b.backgroundColor]; })()`);
    assert.notEqual(c[0], c[1], theme + ': the names stand out from the paper');
    await shot('ai-theme-' + theme);
  }
  await section('creative');
  await js(`document.querySelector('#ai-pane .ai-card [data-act="dismiss"]').focus()`);
  await tick(300);
  assert.equal(await js(`getComputedStyle(document.activeElement).opacity`), '1', 'a focused control shows');
  await section('core');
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
