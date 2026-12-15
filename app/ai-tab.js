'use strict';

/* ================================================================== */
/*  AI TAB — the writer's own model, on the book (ai-client.js)       */
/*  One tab after Darlings while the `ai` feature is on, for prose     */
/*  books only (a script gets its own sections someday). It holds the  */
/*  AI sections: Core (POV, tense, genre, style of writing, the model, */
/*  your instructions), Characters, Locations and Creative. A book's   */
/*  AI data is its sidecar, ai.json, which syncs with it: another      */
/*  device's copy is merged in entry by entry (NeoAI.mergeSidecar).    */
/*  Nothing here ever interrupts the writer: work happens in the       */
/*  background, and its progress and failures show only in the tab's  */
/*  own status line.                                                    */
/* ================================================================== */

const AI_SECTIONS = [
  { key: 'core', label: tk('Core') },
  { key: 'characters', label: tk('Characters') },
  { key: 'locations', label: tk('Locations') },
  { key: 'creative', label: tk('Creative') }
];
const AI_GENRES = [tk('Literary fiction'), tk('Science fiction'), tk('Fantasy'), tk('Mystery'), tk('Thriller'), tk('Horror'),
  tk('Romance'), tk('Historical fiction'), tk('Young adult'), tk('Children’s'), tk('Memoir'), tk('Nonfiction')];
const AI_CORE_FIELDS = ['pov', 'povCharacters', 'tense', 'genre', 'style'];
const AI_MIN_WORDS = 200; // fewer, and there's nothing yet to read a voice from

let aiData = null;          // the open book's sidecar
let aiDataBook = null;      // whose it is
let aiDataSaved = '';       // as last read from / written to disk
let aiSaveTimer = null;
let aiConn = null;          // this device's connection (window.neo.ai.settings)
let aiSection = 'core';
let aiStatusText = '';
let aiStatusBad = false;
let aiCoreRunning = null;   // the Core reading in flight

const aiTabShown = () => !!book && featureOn('ai') && !isScript() && !!window.neo.ai && typeof NeoAI !== 'undefined';

function emptyAiData() {
  return { version: 1, model: '', core: { edited: {}, at: {} }, instructions: '', at: {} };
}

function aiNormalize(data) {
  const d = { ...emptyAiData(), ...(data && typeof data === 'object' ? data : {}) };
  d.core = { ...(d.core || {}) };
  d.core.edited = d.core.edited || {};
  d.core.at = d.core.at || {};
  d.at = d.at || {};
  return d;
}

// a scan or a reading in flight holds parts of aiData: a merge waits for it
const aiBusy = () => !!aiCoreRunning || Object.values(aiScanning).some(Boolean) || aiBgRunning || aiCreativeRunning;

// ---- the tab ----

function syncAiTab() {
  let tab = $('.tab[data-tab="ai"]');
  if (!tab) {
    tab = document.createElement('div');
    tab.className = 'tab ai-tab';
    tab.setAttribute('role', 'tab');
    tab.tabIndex = 0;
    tab.setAttribute('aria-selected', 'false');
    tab.dataset.tab = 'ai';
    tab.addEventListener('click', () => switchTab('ai'));
    $('#tabs').appendChild(tab);
  }
  tab.textContent = t('AI');
  const shown = aiTabShown();
  tab.hidden = !shown;
  if (!shown && currentTab === 'ai' && book) switchTab('manuscript');
  if (!$('#ai-pane')) {
    const pane = document.createElement('div');
    pane.id = 'ai-pane';
    pane.hidden = true;
    $('#aux-paper').appendChild(pane);
  }
}

// switchTab's part: the pane in the paper's place
function showAiPane(on) {
  syncAiTab();
  $('#ai-pane').hidden = !on;
  if (!on) return;
  $('#aux-title').textContent = t('AI');
  renderAiTab();
  aiLoadConnection().then(() => { if (currentTab === 'ai') renderAiTab(); maybeReadCore(); });
}

function aiSay(text, bad) {
  aiStatusText = text || '';
  aiStatusBad = !!bad;
  const el = $('#ai-pane .ai-status');
  if (el) { el.textContent = aiStatusText; el.classList.toggle('bad', aiStatusBad); }
}

function renderAiTab() {
  const pane = $('#ai-pane');
  if (!pane || !book) return;
  if (!aiData || aiDataBook !== book.id) { pane.innerHTML = `<p class="ai-status">${t('Reading…')}</p>`; return; }
  pane.innerHTML = `
    <nav class="ai-sections" role="tablist">${AI_SECTIONS.map((s) =>
      `<button type="button" role="tab" class="ai-section-tab${s.key === aiSection ? ' active' : ''}" aria-selected="${s.key === aiSection}" data-ai-section="${s.key}">${t(s.label)}</button>`).join('')}</nav>
    <p class="ai-status${aiStatusBad ? ' bad' : ''}" role="status">${escHtml(aiStatusText)}</p>
    <div class="ai-body"></div>`;
  pane.querySelectorAll('[data-ai-section]').forEach((b) => { b.onclick = () => { aiSection = b.dataset.aiSection; renderAiTab(); }; });
  const body = pane.querySelector('.ai-body');
  if (!aiConn || !aiConn.url) {
    body.innerHTML = `<p class="ai-empty">${t('Connect your model first: {menu}, then AI.', { menu: IS_POCKET ? t('⋯ → Options…') : window.neo.platform === 'darwin' ? t('NEO → Options…') : t('File → Options…') })}</p>`;
  }
  if (aiSection === 'core') renderAiCore(body);
  else if (aiSection === 'creative') renderAiCreative(body); // app/ai-scan.js
  else renderAiEntities(body, aiSection); // app/ai-entities.js
}

// ---- the sidecar ----

// the feature turned on or off while a book is open
function aiFeatureChanged() {
  if (book && featureOn('ai') && aiDataBook !== book.id) aiBookOpened();
  else syncAiTab();
}

async function aiBookOpened() {
  syncAiTab();
  aiData = null;
  aiDataBook = null;
  aiStatusText = '';
  aiStatusBad = false;
  if (!book || !featureOn('ai') || !window.neo.ai) return;
  const bookId = book.id;
  const data = await window.neo.readJSON(bookId, 'ai', null).catch(() => null);
  if (!book || book.id !== bookId) return;
  aiData = aiNormalize(data);
  aiDataBook = bookId;
  aiLastScanAt = Date.now();
  aiWrittenSince = false;
  aiDataSaved = data ? JSON.stringify(data) : '';
  await aiLoadConnection();
  if (currentTab === 'ai') renderAiTab();
  // the book opens first; the reading waits its turn behind it
  setTimeout(() => { if (book && book.id === bookId) maybeReadCore(); }, 2000);
}

function aiBookClosed(bookId) {
  clearTimeout(aiSaveTimer);
  if (bookId && window.neo.ai) window.neo.ai.cancel(bookId);
  if (aiData && aiDataBook) aiWriteNow({ closing: true });
  aiData = null;
  aiDataBook = null;
  aiCoreRunning = null;
}

function aiSave() {
  clearTimeout(aiSaveTimer);
  aiSaveTimer = setTimeout(aiWriteNow, 600);
}

// Written only when something changed: the library syncs, and an
// unchanged file rewritten would fight the other device. What another
// device wrote since is merged in first, so neither loses its findings.
async function aiWriteNow({ closing = false } = {}) {
  if (!aiData || !aiDataBook) return;
  if (aiBusy() && !closing) { aiSave(); return; }
  const data = aiData;
  const bookId = aiDataBook;
  if (JSON.stringify(data) === aiDataSaved) return;
  const merged = await aiMergeFromDisk(bookId, data);
  const text = JSON.stringify(merged);
  if (text === aiDataSaved) return;
  aiDataSaved = text;
  window.neo.writeJSON(bookId, 'ai', merged).catch((err) => window.neo.logError('ai.json write: ' + (err && err.message || err)));
}

// ai.json as it is on disk, merged into `data` (in place, while it is
// still the open book's) when another device changed it
async function aiMergeFromDisk(bookId, data) {
  const disk = await window.neo.readJSON(bookId, 'ai', null).catch(() => null);
  if (!disk || JSON.stringify(disk) === aiDataSaved) return data;
  const merged = aiNormalize(NeoAI.mergeSidecar(data, disk));
  if (aiDataBook === bookId) aiDataSaved = JSON.stringify(disk); // seen: written over only if the merge differs
  if (aiData === data && aiDataBook === bookId) {
    for (const k of Object.keys(aiData)) if (!(k in merged)) delete aiData[k];
    Object.assign(aiData, merged);
    for (const kind of Object.keys(AI_ENTITY_KINDS)) if (aiData[kind]) aiFlagSameNames(kind);
    if (currentTab === 'ai') renderAiTab();
    return aiData;
  }
  return merged;
}

// another device's findings, taken in while nothing here is reading
async function aiSyncFromDisk() {
  if (!aiData || !aiDataBook || aiBusy()) return;
  const before = JSON.stringify(aiData);
  await aiMergeFromDisk(aiDataBook, aiData);
  if (aiData && JSON.stringify(aiData) !== before) aiSave();
}

async function aiLoadConnection() {
  if (!window.neo.ai) return null;
  aiConn = await window.neo.ai.settings().catch(() => null);
  return aiConn;
}

// The model for this book: its own choice when this device's server has
// it, else the device's default (said quietly in Core)
function aiModel() {
  const want = aiData && aiData.model;
  const models = (aiConn && aiConn.models) || [];
  if (want && (!models.length || models.some((m) => m.id === want))) return { id: want, missing: false };
  return { id: (aiConn && aiConn.defaultModel) || '', missing: !!want };
}

function aiMaxContext() {
  const m = aiModel();
  const model = ((aiConn && aiConn.models) || []).find((x) => x.id === m.id);
  return NeoAI.effectiveMaxContext(aiConn && aiConn.maxContext, model && model.context);
}

// ---- the book as the model reads it ----

// [{ id, chId, text }] for every paragraph of prose, in the book's order;
// gray outline ghosts and scene breaks are not the writer's prose
function aiBookParagraphs() {
  const out = [];
  let n = 0;
  for (const chId of book.chapterOrder) {
    if (!isStory(chId)) continue;
    n++;
    const holder = cleanChapterEl(chId);
    let i = 0;
    for (const p of holder.querySelectorAll('p')) {
      if (p.classList.contains('ghost') || p.classList.contains('scene-break')) continue;
      const text = p.textContent.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      out.push({ id: 'c' + n + 'p' + (++i), chId, text });
    }
  }
  return out;
}

// The outline as text: each chapter's heading and card, then its sections'
function aiOutlineText() {
  const lines = [];
  for (const chId of book.chapterOrder) {
    if (!isStory(chId)) continue;
    const note = ((book.chapterNotes || {})[chId] || '').trim();
    lines.push(chapterHeading(chId) + (note ? ': ' + note : ''));
    for (const sec of (book.sectionNotes || {})[chId] || []) if ((sec.text || '').trim()) lines.push('  - ' + sec.text.trim());
  }
  return lines.length > 1 || (lines[0] || '').includes(':') ? lines.join('\n') : '';
}

async function aiNotesText() {
  const html = await auxRead(book.id, 'notes').catch(() => '');
  const div = document.createElement('div');
  div.innerHTML = html || '';
  return plainText(div).replace(/\n{3,}/g, '\n\n').trim();
}

// A book longer than one request: the opening, then paragraphs taken
// evenly from the rest, in order, until about `tokens` are chosen
function aiSampleParagraphs(paras, tokens) {
  const cost = (p) => NeoAI.estimateTokens(p.text) + 4;
  const total = paras.reduce((s, p) => s + cost(p), 0);
  if (total <= tokens) return paras;
  const picked = [];
  let used = 0;
  let i = 0;
  for (; i < paras.length && used + cost(paras[i]) <= tokens * 0.4; i++) { picked.push(paras[i]); used += cost(paras[i]); }
  const rest = paras.slice(i);
  const avg = rest.reduce((s, p) => s + cost(p), 0) / Math.max(1, rest.length);
  const n = Math.max(1, Math.floor((tokens - used) / avg));
  const step = rest.length / n;
  for (let k = 0; k < n; k++) {
    const p = rest[Math.floor(k * step)];
    if (p && used + cost(p) <= tokens) { picked.push(p); used += cost(p); }
  }
  return picked;
}

// One request about the book. Core and the writer's instructions go with
// every one (Core leaves itself out while it is being read); Notes and the
// Outline go in their own sections; the cap is this device's max context.
async function aiAsk({ task, paragraphs, known, withCore = true, priority = 0, maxTokens, notes }) {
  const core = withCore && aiData ? aiData.core : null;
  if (notes == null) notes = await aiNotesText();
  const p = NeoAI.buildPrompt({
    task,
    core,
    instructions: aiData && aiData.instructions,
    outline: aiOutlineText(),
    notes,
    known,
    paragraphs,
    maxContext: aiMaxContext(),
    reserve: maxTokens || NeoAI.DEFAULT_RESERVE
  });
  const r = await window.neo.ai.complete({ model: aiModel().id, system: p.system, user: p.user, maxTokens, priority, tag: book.id });
  if (r.error) { const e = new Error(r.error); e.cancelled = !!r.cancelled; throw e; }
  return r.text;
}

// ---- Core ----

const AI_CORE_TASK = (fields) => `You are a careful reader helping an author understand their own manuscript. Read the excerpt in <manuscript> (the author's notes and outline are context, not prose) and answer with ONLY a JSON object holding these keys:
${fields.includes('pov') ? '- "pov": the narrative point of view: "first", "second", "third" or "mixed" (several narrators or viewpoints)\n- "povCharacters": an array with the name of each point-of-view character, if the text makes it clear; otherwise []\n' : ''}${fields.includes('tense') ? '- "tense": "past" or "present"\n' : ''}${fields.includes('genre') ? '- "genre": the genre, in a few words (for example "Science fiction" or "Cozy mystery")\n' : ''}${fields.includes('style') ? '- "style": four to six sentences on the author\'s style of writing: voice and tone; vocabulary and word choice (narrow or wide, plain or unusual); whether it is descriptive, narrative, technical, academic, lyrical; sentence structure and rhythm; and any recurring grammar errors or quirks. Describe the writing as it is; do not give advice.\n' : ''}Base every answer on the text alone. Write the answers in the language of the manuscript.`;

function aiCoreEmpty() {
  const c = aiData && aiData.core;
  return !c || AI_CORE_FIELDS.every((f) => !c[f] || (Array.isArray(c[f]) && !c[f].length));
}

// The first time a book is opened with AI on and Core still empty, Core is
// read from the book once, in the background
function maybeReadCore() {
  if (!aiData || !book || aiDataBook !== book.id || !aiConn || !aiConn.url) return;
  if (aiData.core.detectedAt || !aiCoreEmpty() || aiCoreRunning) return;
  if (bookWordCount() < AI_MIN_WORDS) return;
  readCore(AI_CORE_FIELDS);
}

async function readCore(fields, { priority = 0 } = {}) {
  if (aiCoreRunning) return aiCoreRunning;
  const bookId = book.id;
  aiSay(t('Reading the book for Core…'));
  aiCoreRunning = (async () => {
    try {
      const notes = await aiNotesText();
      const room = aiMaxContext() - NeoAI.DEFAULT_RESERVE - NeoAI.estimateTokens(AI_CORE_TASK(fields) + notes + aiOutlineText() + (aiData.instructions || '')) - 200;
      const paras = aiSampleParagraphs(aiBookParagraphs(), Math.max(500, room));
      const text = await aiAsk({ task: AI_CORE_TASK(fields), paragraphs: paras, withCore: false, priority });
      if (!book || book.id !== bookId || aiDataBook !== bookId) return;
      const got = NeoAI.parseJSON(text);
      const c = aiData.core;
      for (const f of fields) {
        if (c.edited[f] || got[f] == null) continue;
        if (f === 'pov') c.pov = ['first', 'second', 'third', 'mixed'].includes(String(got.pov).toLowerCase()) ? String(got.pov).toLowerCase() : c.pov;
        else if (f === 'povCharacters') c.povCharacters = Array.isArray(got.povCharacters) ? got.povCharacters.map(String).filter(Boolean).slice(0, 12) : c.povCharacters;
        else if (f === 'tense') c.tense = ['past', 'present'].includes(String(got.tense).toLowerCase()) ? String(got.tense).toLowerCase() : c.tense;
        else c[f] = String(got[f]).trim();
        c.at[f] = new Date().toISOString();
      }
      c.detectedAt = new Date().toISOString();
      aiSave();
      aiSay('');
    } catch (err) {
      if (!book || book.id !== bookId) return;
      if (err.cancelled) { aiSay(''); return; }
      aiSay(t('Couldn’t read the book: {error}', { error: err.message }), true);
    } finally {
      aiCoreRunning = null;
      if (book && book.id === bookId && currentTab === 'ai') renderAiTab();
    }
  })();
  if (currentTab === 'ai') renderAiTab();
  return aiCoreRunning;
}

function renderAiCore(body) {
  const c = aiData.core;
  const sel = (key, opts) => `<select data-core="${key}"><option value="">—</option>${opts.map(([v, l]) => `<option value="${v}"${c[key] === v ? ' selected' : ''}>${t(l)}</option>`).join('')}</select>`;
  const m = aiModel();
  const models = (aiConn && aiConn.models) || [];
  const def = (aiConn && aiConn.defaultModel) || '';
  const busy = !!aiCoreRunning;
  const wrap = document.createElement('div');
  wrap.className = 'ai-core';
  wrap.innerHTML = `
    <div class="ai-row">
      <label class="ai-field"><span class="ai-label">${t('Point of view')}</span>
        ${sel('pov', [['first', tk('First person')], ['second', tk('Second person')], ['third', tk('Third person')], ['mixed', tk('Mixed')]])}</label>
      <label class="ai-field"><span class="ai-label">${t('Tense')}</span>
        ${sel('tense', [['past', tk('Past')], ['present', tk('Present')]])}</label>
    </div>
    <label class="ai-field"><span class="ai-label">${c.pov === 'mixed' ? t('Point-of-view characters') : t('Point-of-view character')}</span>
      <input type="text" data-core="povCharacters" value="${escHtml((c.povCharacters || []).join(', '))}" placeholder="${t('Names, separated by commas')}" spellcheck="false"></label>
    <label class="ai-field"><span class="ai-label">${t('Genre')}</span>
      <input type="text" data-core="genre" list="ai-genres" value="${escHtml(c.genre || '')}" spellcheck="false">
      <datalist id="ai-genres">${AI_GENRES.map((g) => `<option value="${escHtml(t(g))}">`).join('')}</datalist></label>
    <label class="ai-field"><span class="ai-label">${t('Style of writing')}<button type="button" class="ai-link" data-ai-refresh${busy ? ' disabled' : ''}>${t('Refresh')}</button></span>
      <textarea data-core="style" rows="6" placeholder="${busy ? t('Reading…') : t('Your voice, tone, word choice, sentence structure and habits, as the model reads them.')}">${escHtml(c.style || '')}</textarea></label>
    <label class="ai-field"><span class="ai-label">${t('Your instructions')}</span>
      <textarea data-ai-instructions rows="4" placeholder="${t('Anything every AI request about this book should know.')}">${escHtml(aiData.instructions || '')}</textarea></label>
    <label class="ai-field"><span class="ai-label">${t('Model')}</span>
      <select data-ai-model>
        <option value="">${IS_POCKET ? (def ? t('This device’s default ({model})', { model: escHtml(def) }) : t('This device’s default')) : (def ? t('This computer’s default ({model})', { model: escHtml(def) }) : t('This computer’s default'))}</option>
        ${models.map((x) => `<option value="${escHtml(x.id)}"${aiData.model === x.id ? ' selected' : ''}>${escHtml(x.name || x.id)}</option>`).join('')}
        ${aiData.model && !models.some((x) => x.id === aiData.model) ? `<option value="${escHtml(aiData.model)}" selected>${escHtml(aiData.model)}</option>` : ''}
      </select></label>
    ${m.missing ? `<p class="ai-note">${(IS_POCKET ? t('{model} isn’t on this device’s server, so {other} is used here.', { model: escHtml(aiData.model), other: escHtml(m.id || t('nothing')) }) : t('{model} isn’t on this computer’s server, so {other} is used here.', { model: escHtml(aiData.model), other: escHtml(m.id || t('nothing')) }))}</p>` : ''}`;
  body.appendChild(wrap);

  wrap.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.core) {
      const f = el.dataset.core;
      c[f] = f === 'povCharacters' ? el.value.split(',').map((s) => s.trim()).filter(Boolean) : el.value.trim();
      c.edited[f] = c.at[f] = new Date().toISOString();
      aiSave();
      if (f === 'pov') renderAiTab(); // one character or several
    } else if (el.matches('[data-ai-model]')) {
      aiData.model = el.value;
      aiData.at.model = new Date().toISOString();
      aiSave();
      renderAiTab();
    }
  });
  wrap.addEventListener('input', (e) => {
    if (e.target.matches('[data-ai-instructions]')) { aiData.instructions = e.target.value; aiData.at.instructions = new Date().toISOString(); aiSave(); }
  });
  wrap.querySelector('[data-ai-refresh]').addEventListener('click', async () => {
    if (c.edited.style && (c.style || '').trim()) {
      const ok = await optionModal(t('Replace your style of writing?'), t('You edited it. Refresh reads the book again and writes a new one in its place.'),
        [{ label: t('Replace it'), value: true }]);
      if (!ok) return;
    }
    delete c.edited.style;
    readCore(['style'], { priority: 5 });
  });
}
