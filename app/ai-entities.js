'use strict';

/* ================================================================== */
/*  AI ENTITIES — the Characters (and Locations) sections of the AI    */
/*  tab. A scan reads the paragraphs that changed since the scan mark  */
/*  (all of them, the first time), in batches that fit the max         */
/*  context, several at once; one short merge call then groups the     */
/*  same character found under different names. The writer's edits     */
/*  are never overwritten (a scan's news waits as a suggestion), a      */
/*  doubtful entry gets a conflict mark (‼️) for the writer to settle, */
/*  and one that leaves the text stays, marked, until the writer       */
/*  deletes it.                                                         */
/* ================================================================== */

const AI_ENTITY_KINDS = {
  characters: {
    one: tk('character'),
    detect: tk('Detect characters'),
    empty: tk('No characters yet. Detect characters reads the book and lists everyone in it.'),
    describe: 'personality',
    describeLabel: tk('Personality'),
    task: `You help an author keep track of the characters in their manuscript. <manuscript> holds paragraphs of the book, each with its id in brackets. <known> lists the characters found so far (it may be empty).
Find every character who appears or is mentioned in these paragraphs: a person or being with a name, or with a clear role standing in for one (for example "the innkeeper").
Answer with ONLY a JSON object:
{"characters":[{"name":"the name the text uses most","otherNames":["nicknames, surnames, titles the text also uses"],"personality":"two to four sentences on this character's personality as the text shows it","contradicts":false}]}
For a known character, include them only if they appear in these paragraphs, use their known name, and write the whole updated personality: what is known plus what these paragraphs add. Set "contradicts" to true only if these paragraphs clearly contradict the known personality. Use names exactly as written in the text.`
  },
  locations: {
    one: tk('location'),
    detect: tk('Detect locations'),
    empty: tk('No locations yet. Detect locations reads the book and lists every place in it.'),
    describe: 'description',
    describeLabel: tk('Description'),
    task: `You help an author keep track of the places in their manuscript. <manuscript> holds paragraphs of the book, each with its id in brackets. <known> lists the locations found so far (it may be empty).
Find every location where something happens or that is mentioned in these paragraphs: a named place, or a place clear enough to return to (for example "the ice house").
Answer with ONLY a JSON object:
{"locations":[{"name":"the name the text uses most","otherNames":["other names the text uses for it"],"description":"two to four sentences describing the place as the text shows it: what it looks like, its atmosphere, what happens there","contradicts":false}]}
For a known location, include it only if it appears in these paragraphs, use its known name, and write the whole updated description: what is known plus what these paragraphs add. Set "contradicts" to true only if these paragraphs clearly contradict the known description. Use names exactly as written in the text.`
  }
};

// the batches go out together; the main process sends at most 4 at once
const aiScanning = {};              // kind → true while a scan runs

function aiEntities(kind) {
  if (!aiData[kind] || typeof aiData[kind] !== 'object') aiData[kind] = { items: [], scanMark: {}, scannedAt: '' };
  const e = aiData[kind];
  e.items = Array.isArray(e.items) ? e.items : [];
  e.scanMark = e.scanMark && typeof e.scanMark === 'object' ? e.scanMark : {};
  e.deleted = e.deleted && typeof e.deleted === 'object' ? e.deleted : {};
  return e;
}

// gone from the list for good: the mark keeps another device's copy from
// bringing it back
function aiForget(kind, id) {
  const store = aiEntities(kind);
  store.items = store.items.filter((x) => x.id !== id);
  store.deleted[id] = new Date().toISOString();
}

// two entries that answer to the same name
function aiFlagSameNames(kind) {
  const seen = new Map();
  for (const it of aiEntities(kind).items) {
    const n = aiNorm(it.name);
    if (seen.has(n)) { it.conflict = true; seen.get(n).conflict = true; } else seen.set(n, it);
  }
}

const aiNewId = (kind) => kind.slice(0, 2) + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// A paragraph's fingerprint: what it says, not where it sits
const aiFingerprint = (text) => NeoAI.fingerprint(text);

const aiNorm = (s) => String(s || '').toLocaleLowerCase().replace(/[’']/g, '\'').replace(/\s+/g, ' ').trim();
const aiNamesOf = (item) => [item.name, ...(item.otherNames || [])].map(aiNorm).filter(Boolean);
// what to look for in the text: each name, and without a leading article
// ("the ice house" stands in the text as "an ice house" too)
const aiSearchNames = (item) => [...new Set(aiNamesOf(item).flatMap((n) => [n, n.replace(/^(the|a|an)\s+/i, '')]).filter((n) => n.length > 1))];

// Where a name stands in the text, as a whole word
function aiNameRegex(name) {
  const esc = String(name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp('(^|[^\\p{L}\\p{N}])' + esc + '(?=$|[^\\p{L}\\p{N}])', 'iu');
}

// the chapters an entry's names appear in, in the book's order
function aiChaptersOf(item, paras) {
  const res = aiSearchNames(item).map(aiNameRegex);
  const out = [];
  for (const p of paras) if (!out.includes(p.chId) && res.some((re) => re.test(p.text))) out.push(p.chId);
  return out;
}

function aiKnownText(kind, items) {
  const k = AI_ENTITY_KINDS[kind];
  return items.map((it) => '- ' + it.name + ((it.otherNames || []).length ? ' (also: ' + it.otherNames.join(', ') + ')' : '') +
    (it[k.describe] ? ': ' + String(it[k.describe]).slice(0, 300) : '')).join('\n');
}

// ---- the scan ----

async function aiScanEntities(kind, { priority = 5 } = {}) {
  if (aiScanning[kind] || aiBgRunning || !aiData || !book) return;
  const k = AI_ENTITY_KINDS[kind];
  const bookId = book.id;
  const store = aiEntities(kind);
  const paras = aiBookParagraphs();
  const marked = {};
  for (const [chId, fps] of Object.entries(store.scanMark)) marked[chId] = new Set(fps);
  const fresh = paras.filter((p) => !(marked[p.chId] && marked[p.chId].has(aiFingerprint(p.text))));
  if (!fresh.length) { aiSay(t('Nothing new since the last scan.')); aiMarkGone(kind, paras); return; }
  aiScanning[kind] = true;
  if (currentTab === 'ai') renderAiTab();
  try {
    const notes = await aiNotesText();
    const known = aiKnownText(kind, store.items);
    let groups;
    try {
      groups = NeoAI.batches(fresh, {
        task: k.task, core: aiData.core, instructions: aiData.instructions, outline: aiOutlineText(), notes, known,
        maxContext: aiMaxContext(), reserve: NeoAI.DEFAULT_RESERVE
      });
    } catch (err) {
      aiSay(err.code === 'too-small' ? t('Max context is too small to read this book. Raise it in Options.') : err.message, true);
      return;
    }
    let done = 0;
    let failed = 0;
    aiSay(t('Reading {done} of {n}…', { done: 0, n: groups.length }));
    const found = [];
    await Promise.all(groups.map(async (g) => {
      try {
        const text = await aiAsk({ task: k.task, paragraphs: g, known, notes, priority });
        const got = NeoAI.parseJSON(text);
        const list = Array.isArray(got) ? got : got[kind];
        if (Array.isArray(list)) for (const f of list) if (f && f.name) found.push(f);
      } catch (err) {
        if (err.cancelled) throw err;
        failed++;
        window.neo.logError('ai scan: ' + (err && err.message || err));
      }
      done++;
      if (book && book.id === bookId) aiSay(t('Reading {done} of {n}…', { done, n: groups.length }));
    }));
    if (!book || book.id !== bookId || aiDataBook !== bookId) return;
    await aiMergeFindings(kind, found, priority);
    if (!book || book.id !== bookId) return;
    // only a scan that read everything moves the mark; a part that failed
    // is read again next time
    if (!failed) {
      const mark = {};
      for (const p of paras) (mark[p.chId] = mark[p.chId] || []).push(aiFingerprint(p.text));
      store.scanMark = mark;
      store.scannedAt = new Date().toISOString();
    }
    aiMarkGone(kind, paras);
    aiSave();
    aiSay(failed ? t('{n} parts couldn’t be read. They’ll be read again on the next scan.', { n: failed }) : '', !!failed);
  } catch (err) {
    if (book && book.id === bookId) aiSay(err.cancelled ? '' : t('Couldn’t read the book: {error}', { error: err.message }), !err.cancelled);
  } finally {
    aiScanning[kind] = false;
    if (book && book.id === bookId && currentTab === 'ai') renderAiTab();
  }
}

// Findings from every batch become entries: matched by name first; then
// one short call (names only) groups the rest; then each group lands on
// its entry (or a suggestion under an edited one), or makes a new one.
async function aiMergeFindings(kind, found, priority) {
  if (!found.length) return;
  const k = AI_ENTITY_KINDS[kind];
  const store = aiEntities(kind);
  const now = new Date().toISOString();
  const byName = (name) => store.items.find((it) => aiNamesOf(it).includes(aiNorm(name)));

  // the same name found in several batches is one finding
  const pooled = [];
  for (const f of found) {
    const names = [f.name, ...(Array.isArray(f.otherNames) ? f.otherNames : [])].map(String).filter(Boolean);
    const same = pooled.find((p) => p.names.some((n) => names.some((m) => aiNorm(m) === aiNorm(n))));
    const desc = String(f[k.describe] || '').trim();
    if (same) {
      for (const n of names) if (!same.names.some((m) => aiNorm(m) === aiNorm(n))) same.names.push(n);
      if (desc.length > same.desc.length) same.desc = desc;
      same.contradicts = same.contradicts || !!f.contradicts;
    } else pooled.push({ names, desc, contradicts: !!f.contradicts });
  }

  // what no name ties to an entry may still be someone already listed
  const loose = pooled.filter((p) => !p.names.some(byName));
  if (loose.length && store.items.length + loose.length > 1) {
    const list = [...store.items.map((it) => ({ entry: it, names: [it.name, ...(it.otherNames || [])] })), ...loose.map((p) => ({ finding: p, names: p.names }))];
    try {
      const r = await window.neo.ai.complete({
        model: aiModel().id,
        system: `Below is a numbered list of ${kind} found in a manuscript, each with the names the text uses. Some may be the same ${t(k.one)} under different names. Answer with ONLY a JSON object {"groups":[[1,4],[2,7]]} listing the groups of numbers that are the same; leave out any that stand alone.`,
        user: list.map((x, i) => (i + 1) + '. ' + x.names.join('; ')).join('\n'),
        maxTokens: 1024,
        priority,
        tag: book.id
      });
      if (r.error) throw new Error(r.error);
      const groups = (NeoAI.parseJSON(r.text).groups || []).filter(Array.isArray);
      for (const g of groups) {
        const members = [...new Set(g.map((n) => list[Number(n) - 1]).filter(Boolean))];
        const entries = members.filter((m) => m.entry).map((m) => m.entry);
        const findings = members.filter((m) => m.finding && !m.finding.merged && !m.finding.into).map((m) => m.finding);
        // two entries already listed: the writer decides
        if (entries.length > 1) for (const e of entries) e.conflict = true;
        if (!findings.length) continue;
        if (entries.length) { for (const f of findings) f.into = entries[0]; continue; }
        const head = findings[0];
        for (const f of findings.slice(1)) {
          for (const n of f.names) if (!head.names.some((m) => aiNorm(m) === aiNorm(n))) head.names.push(n);
          if (f.desc.length > head.desc.length) head.desc = f.desc;
          f.merged = true;
        }
      }
    } catch (err) {
      window.neo.logError('ai merge: ' + (err && err.message || err));
    }
  }

  for (const p of pooled) {
    if (p.merged) continue;
    const entry = p.into || p.names.map(byName).find(Boolean);
    if (entry) aiApplyFinding(kind, entry, p, now);
    else {
      store.items.push({
        id: aiNewId(kind), name: p.names[0], otherNames: p.names.slice(1), [k.describe]: p.desc,
        notes: '', editedAt: null, updatedAt: now, suggestion: null, conflict: false, gone: false
      });
    }
  }
  aiFlagSameNames(kind);
}

function aiApplyFinding(kind, entry, p, now) {
  const k = AI_ENTITY_KINDS[kind];
  const newNames = p.names.filter((n) => !aiNamesOf(entry).includes(aiNorm(n)));
  if (p.contradicts) entry.conflict = true;
  if (entry.editedAt) {
    // the writer's words stay; the scan's news waits beneath them
    const s = entry.suggestion || {};
    if (p.desc && p.desc !== entry[k.describe]) s[k.describe] = p.desc;
    if (newNames.length) s.otherNames = [...new Set([...(s.otherNames || []), ...newNames])];
    entry.suggestion = Object.keys(s).length ? s : null;
    return;
  }
  if (p.desc) entry[k.describe] = p.desc;
  entry.otherNames = [...(entry.otherNames || []), ...newNames];
  entry.updatedAt = now;
}

function aiMarkGone(kind, paras) {
  const store = aiEntities(kind);
  for (const it of store.items) {
    const chs = aiChaptersOf(it, paras);
    it.gone = !chs.length;
    it.chapters = chs;
    it.firstAppearance = chs[0] || null;
  }
  if (currentTab === 'ai') renderAiTab();
}

// ---- the section ----

let aiPicked = {}; // kind → the entry shown on the right

function renderAiEntities(body, kind) {
  const k = AI_ENTITY_KINDS[kind];
  if (!k) return;
  const store = aiEntities(kind);
  const busy = !!aiScanning[kind];
  const items = store.items.slice().sort((a, b) => (a.gone - b.gone) || a.name.localeCompare(b.name, NeoI18n.getLocale()));
  if (!items.some((it) => it.id === aiPicked[kind])) aiPicked[kind] = items[0] ? items[0].id : null;
  const wrap = document.createElement('div');
  wrap.className = 'ai-entities';
  wrap.innerHTML = `
    <div class="ai-entity-top"><button type="button" class="btn-quiet ai-detect"${busy || !aiConn || !aiConn.url ? ' disabled' : ''}>${busy ? t('Reading…') : t(k.detect)}</button>
      ${store.scannedAt ? `<span class="ai-when">${t('Last read {when}', { when: new Date(store.scannedAt).toLocaleString(NeoI18n.getLocale(), { dateStyle: 'medium', timeStyle: 'short' }) })}</span>` : ''}</div>
    ${items.length ? `<div class="ai-split">
      <ul class="ai-list" role="listbox">${items.map((it) => `
        <li role="option" tabindex="0" data-id="${escHtml(it.id)}" aria-selected="${it.id === aiPicked[kind]}" class="${it.id === aiPicked[kind] ? 'picked' : ''}${it.gone ? ' gone' : ''}">
          <span class="ai-name">${escHtml(it.name)}</span>${it.conflict ? '<span class="ai-conflict" title="' + escHtml(t('Needs your eye: a duplicate, or a contradiction')) + '">‼️</span>' : ''}${it.suggestion ? '<span class="ai-sugg-dot" title="' + escHtml(t('A suggestion waits')) + '">•</span>' : ''}<span class="ai-arrow" aria-hidden="true">›</span>
        </li>`).join('')}</ul>
      <div class="ai-detail"></div>
    </div>` : `<p class="ai-empty">${t(k.empty)}</p>`}`;
  body.appendChild(wrap);
  wrap.querySelector('.ai-detect').onclick = () => aiScanEntities(kind);
  wrap.querySelectorAll('.ai-list li').forEach((li) => {
    const pick = () => { aiPicked[kind] = li.dataset.id; renderAiTab(); };
    li.onclick = pick;
    li.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = e.key === 'ArrowDown' ? li.nextElementSibling : li.previousElementSibling;
        if (next) { aiPicked[kind] = next.dataset.id; renderAiTab(); const el = $(`#ai-pane .ai-list li[data-id="${next.dataset.id}"]`); if (el) el.focus(); }
      }
    };
  });
  const it = store.items.find((x) => x.id === aiPicked[kind]);
  if (it) renderAiEntityDetail(wrap.querySelector('.ai-detail'), kind, it);
}

function renderAiEntityDetail(el, kind, it) {
  const k = AI_ENTITY_KINDS[kind];
  const others = aiEntities(kind).items.filter((x) => x.id !== it.id);
  const chapterList = (it.chapters || []).filter((c) => book.chapterOrder.includes(c));
  el.innerHTML = `
    ${it.conflict ? `<p class="ai-note ai-conflict-note">‼️ ${t('This entry may be a duplicate, or the text may contradict it. Merge, split or edit it, then mark it settled.')} <button type="button" class="ai-link shown" data-act="settle">${t('Mark settled')}</button></p>` : ''}
    ${it.gone ? `<p class="ai-note">${t('No longer in the text.')}</p>` : ''}
    <label class="ai-field"><span class="ai-label">${t('Name')}</span><input type="text" data-f="name" value="${escHtml(it.name)}" spellcheck="false"></label>
    <label class="ai-field"><span class="ai-label">${t('Other names')}</span><input type="text" data-f="otherNames" value="${escHtml((it.otherNames || []).join(', '))}" placeholder="${t('Names, separated by commas')}" spellcheck="false"></label>
    <label class="ai-field"><span class="ai-label">${t(k.describeLabel)}</span><textarea data-f="${k.describe}" rows="6">${escHtml(it[k.describe] || '')}</textarea></label>
    ${it.suggestion ? `<div class="ai-suggestion"><span class="ai-label">${t('The last scan suggests')}</span>
      ${it.suggestion[k.describe] ? `<p>${escHtml(it.suggestion[k.describe])}</p>` : ''}
      ${it.suggestion.otherNames ? `<p>${t('Other names')}: ${escHtml(it.suggestion.otherNames.join(', '))}</p>` : ''}
      <button type="button" class="ai-link shown" data-act="accept">${t('Accept')}</button> <button type="button" class="ai-link shown" data-act="dismiss">${t('Dismiss')}</button></div>` : ''}
    <p class="ai-meta">${kind === 'characters'
      ? (chapterList[0] ? t('First appears in {chapter}', { chapter: escHtml(chapterHeading(chapterList[0])) }) : '')
      : (chapterList.length ? t('In {chapters}', { chapters: chapterList.map((c) => escHtml(chapterHeading(c))).join(', ') }) : '')}</p>
    <label class="ai-field"><span class="ai-label">${t('Your notes')}</span><textarea data-f="notes" rows="3">${escHtml(it.notes || '')}</textarea></label>
    <div class="ai-entity-actions">
      ${others.length ? `<select data-act="merge"><option value="">${t('Merge into…')}</option>${others.map((o) => `<option value="${escHtml(o.id)}">${escHtml(o.name)}</option>`).join('')}</select>` : ''}
      <button type="button" class="btn-quiet" data-act="split">${t('Split')}</button>
      <button type="button" class="btn-quiet" data-act="delete">${t('Delete')}</button>
    </div>`;
  const store = aiEntities(kind);
  el.addEventListener('change', (e) => {
    const f = e.target.dataset.f;
    if (f) {
      if (f === 'otherNames') it.otherNames = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
      else if (f === 'name') it.name = e.target.value.trim() || it.name;
      else it[f] = e.target.value;
      it.at = new Date().toISOString();
      if (f !== 'notes') it.editedAt = it.at;
      aiSave();
      if (f === 'name') renderAiTab();
    } else if (e.target.dataset.act === 'merge' && e.target.value) {
      const into = store.items.find((x) => x.id === e.target.value);
      if (!into) return;
      into.otherNames = [...new Set([...(into.otherNames || []), it.name, ...(it.otherNames || [])])].filter((n) => aiNorm(n) !== aiNorm(into.name));
      if (it[k.describe] && it[k.describe] !== into[k.describe]) into[k.describe] = [into[k.describe], it[k.describe]].filter(Boolean).join('\n\n');
      if (it.notes) into.notes = [into.notes, it.notes].filter(Boolean).join('\n\n');
      into.editedAt = into.at = new Date().toISOString();
      into.conflict = false;
      aiForget(kind, it.id);
      aiPicked[kind] = into.id;
      aiMarkGone(kind, aiBookParagraphs());
      aiSave();
      renderAiTab();
    }
  });
  el.querySelectorAll('[data-act]').forEach((b) => {
    if (b.tagName !== 'BUTTON') return;
    b.onclick = async () => {
      const act = b.dataset.act;
      if (act === 'settle') it.conflict = false;
      else if (act === 'accept') {
        const s = it.suggestion || {};
        if (s[k.describe]) it[k.describe] = s[k.describe];
        if (s.otherNames) it.otherNames = [...new Set([...(it.otherNames || []), ...s.otherNames])];
        it.suggestion = null;
      } else if (act === 'dismiss') it.suggestion = null;
      else if (act === 'split') {
        const copy = { ...it, id: aiNewId(kind), name: it.name + ' (2)', otherNames: [], notes: '', suggestion: null, conflict: false, editedAt: new Date().toISOString() };
        it.conflict = false;
        aiEntities(kind).items.push(copy);
        aiPicked[kind] = copy.id;
      } else if (act === 'delete') {
        const ok = await optionModal(t('Delete {name}?', { name: escHtml(it.name) }), t('Only this list forgets them. Your book is untouched.'), [{ label: t('Delete'), value: true, danger: true }]);
        if (!ok) return;
        aiForget(kind, it.id);
      }
      it.at = new Date().toISOString();
      aiSave();
      renderAiTab();
    };
  });
}
