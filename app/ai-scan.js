'use strict';

/* ================================================================== */
/*  AI SCAN — the background scan and the Creative section.            */
/*  Every few minutes (library.aiScanMinutes, 15 unless set; 0 is off), */
/*  and only on the device the book is being written on, the chapters   */
/*  whose paragraphs changed since the scan mark are read once, in one  */
/*  request per batch that asks for everything at once: characters,     */
/*  locations, ideas and things to consider. It never starts while the  */
/*  writer is typing, and its news lands quietly in the AI tab. The     */
/*  section buttons (Detect…, Get things moving) read right away.       */
/* ================================================================== */

const AI_SCAN_TICK = 30 * 1000;   // how often the timer looks
const AI_QUIET_MS = 5 * 1000;     // this long without a keystroke first
const AI_CREATIVE_MAX = 8;        // items one scan adds to each list, at most
const AI_CREATIVE_KNOWN = 60;     // of each list, the newest the model is told of
const AI_DISMISSED_MAX = 300;

let aiLastInput = 0;              // the last keystroke on the page
let aiWrittenSince = false;       // written on here since the last scan
let aiLastScanAt = 0;
let aiBgRunning = false;
let aiCreativeRunning = false;

const AI_CREATIVE_ASKS = `- "ideas": three to six short suggestions (one or two sentences each) about the ideas the author is writing in these paragraphs: ways to develop, deepen, complicate or pay them off. Be specific to this book, not generic writing advice.
- "considerations": three to six things that are not discussed anywhere in the book, judging by the manuscript, <notes> and <outline>, but would be worth the author's thought: gaps, unanswered questions, consequences, other angles. One or two sentences each.
Never repeat or rephrase anything <known> lists under "Already listed" or "Not wanted".`;

const AI_SCAN_TASK = `You help an author with their manuscript. <manuscript> holds paragraphs of the book, each with its id in brackets. <known> lists what has been found so far (it may be empty).
Answer with ONLY a JSON object with these four keys:
{"characters":[{"name":"","otherNames":[],"personality":"","contradicts":false}],"locations":[{"name":"","otherNames":[],"description":"","contradicts":false}],"ideas":["…"],"considerations":["…"]}
- "characters": every character who appears or is mentioned in these paragraphs: a person or being with a name, or with a clear role standing in for one. "name" is the name the text uses most, "otherNames" the nicknames, surnames and titles it also uses, "personality" two to four sentences on their personality as the text shows it.
- "locations": every location where something happens or that is mentioned in these paragraphs: a named place, or one clear enough to return to. "description" is two to four sentences on the place as the text shows it.
For a known character or location, include it only if it appears in these paragraphs, use its known name, and write the whole updated personality or description: what is known plus what these paragraphs add. Set "contradicts" to true only if these paragraphs clearly contradict what is known. Use names exactly as written in the text.
${AI_CREATIVE_ASKS}`;

const AI_CREATIVE_TASK = `You help an author keep their book moving. <manuscript> holds paragraphs of the book, in order (the pages they wrote last, or the whole book, sampled when it is long); <notes> and <outline> are their own plans; <known> lists suggestions they already have or don't want.
Answer with ONLY a JSON object: {"ideas":["…"],"considerations":["…"]}
${AI_CREATIVE_ASKS}`;

// the page's keystrokes, not a dialog's or a snapshot's
document.addEventListener('input', (e) => {
  const el = e.target && e.target.closest ? e.target.closest('.chapter-body') : null;
  if (!el || el.closest('#snap-view')) return;
  aiLastInput = Date.now();
  aiWrittenSince = true;
}, true);

const aiScanMinutes = () => {
  const m = Number(library && library.aiScanMinutes);
  return Number.isFinite(m) && m >= 0 ? m : 15;
};

function aiCreative() {
  if (!aiData.creative || typeof aiData.creative !== 'object') aiData.creative = { ideas: [], considerations: [], dismissed: [], updatedAt: '' };
  const c = aiData.creative;
  for (const k of ['ideas', 'considerations', 'dismissed']) c[k] = Array.isArray(c[k]) ? c[k] : [];
  return c;
}

// ---- the timer ----

function aiScanDue(now = Date.now()) {
  const mins = aiScanMinutes();
  if (!mins || !aiWrittenSince || aiBusy()) return false;
  if (!aiTabShown() || !aiData || aiDataBook !== book.id || !aiConn || !aiConn.url) return false;
  if (now - aiLastInput < AI_QUIET_MS) return false;
  return now - aiLastScanAt >= mins * 60 * 1000;
}

function aiScanTick() {
  if (!book || !aiData) return;
  if (aiScanDue()) aiBackgroundScan();
  else if (document.visibilityState === 'visible') aiSyncFromDisk();
}
setInterval(aiScanTick, AI_SCAN_TICK);

// ---- the combined scan ----

// the paragraphs a scan mark doesn't hold
function aiFreshIn(mark, paras) {
  const marked = {};
  for (const [chId, fps] of Object.entries(mark || {})) marked[chId] = new Set(fps);
  return paras.filter((p) => !(marked[p.chId] && marked[p.chId].has(aiFingerprint(p.text))));
}
const aiFreshParagraphs = (kind, paras) => aiFreshIn(aiEntities(kind).scanMark, paras);

function aiMarkOf(paras) {
  const mark = {};
  for (const p of paras) (mark[p.chId] = mark[p.chId] || []).push(aiFingerprint(p.text));
  return mark;
}

function aiCreativeKnown() {
  const c = aiCreative();
  const have = [...c.ideas.slice(0, AI_CREATIVE_KNOWN), ...c.considerations.slice(0, AI_CREATIVE_KNOWN)].map((it) => '- ' + it.text);
  // what was dismissed is kept only as fingerprints, plus its words for a while
  const nope = (c.dismissedText || []).slice(-30).map((s) => '- ' + s);
  return [have.length ? 'Already listed:\n' + have.join('\n') : '', nope.length ? 'Not wanted:\n' + nope.join('\n') : ''].filter(Boolean).join('\n\n');
}

async function aiBackgroundScan({ priority = 0 } = {}) {
  if (aiBusy() || !aiData || !book) return;
  const bookId = book.id;
  aiBgRunning = true;
  aiWrittenSince = false;
  aiLastScanAt = Date.now();
  try {
    const paras = aiBookParagraphs();
    const fresh = new Set([...aiFreshParagraphs('characters', paras), ...aiFreshParagraphs('locations', paras)].map((p) => p.id));
    if (!fresh.size) return;
    // the changed paragraphs, with the rest of their chapter around them
    const chapters = new Set(paras.filter((p) => fresh.has(p.id)).map((p) => p.chId));
    const send = paras.filter((p) => chapters.has(p.chId));
    const notes = await aiNotesText();
    const known = [
      'Characters:\n' + (aiKnownText('characters', aiEntities('characters').items) || '(none yet)'),
      'Locations:\n' + (aiKnownText('locations', aiEntities('locations').items) || '(none yet)'),
      aiCreativeKnown()
    ].filter(Boolean).join('\n\n');
    const reserve = Math.min(8192, Math.floor(aiMaxContext() / 4)); // the answer is four lists
    let groups;
    try {
      groups = NeoAI.batches(send, {
        task: AI_SCAN_TASK, core: aiData.core, instructions: aiData.instructions, outline: aiOutlineText(), notes, known,
        maxContext: aiMaxContext(), reserve
      });
    } catch (err) {
      aiSay(err.code === 'too-small' ? t('Max context is too small to read this book. Raise it in Options.') : err.message, true);
      return;
    }
    aiSay(t('Reading new pages…'));
    const found = { characters: [], locations: [], ideas: [], considerations: [] };
    let failed = 0;
    await Promise.all(groups.map(async (g) => {
      try {
        const got = NeoAI.parseJSON(await aiAsk({ task: AI_SCAN_TASK, paragraphs: g, known, notes, priority, maxTokens: reserve }));
        for (const k of Object.keys(found)) if (Array.isArray(got[k])) found[k].push(...got[k].filter(Boolean));
      } catch (err) {
        if (err.cancelled) throw err;
        failed++;
        window.neo.logError('ai background scan: ' + (err && err.message || err));
      }
    }));
    if (!book || book.id !== bookId || aiDataBook !== bookId) return;
    for (const kind of ['characters', 'locations']) {
      await aiMergeFindings(kind, found[kind].filter((f) => f && f.name), priority);
      if (!book || book.id !== bookId) return;
      if (!failed) {
        aiEntities(kind).scanMark = aiMarkOf(paras);
        aiEntities(kind).scannedAt = new Date().toISOString();
      }
      aiMarkGone(kind, paras);
    }
    aiApplyCreative(found);
    if (!failed) {
      aiCreative().scanMark = aiMarkOf(paras);
      aiCreative().scannedAt = new Date().toISOString();
    }
    aiSave();
    aiSay(failed ? t('{n} parts couldn’t be read. They’ll be read again on the next scan.', { n: failed }) : '', !!failed);
  } catch (err) {
    if (book && book.id === bookId) aiSay(err.cancelled ? '' : t('Couldn’t read the book: {error}', { error: err.message }), !err.cancelled);
    aiWrittenSince = true; // try again next time
  } finally {
    aiBgRunning = false;
    if (book && book.id === bookId && currentTab === 'ai') renderAiTab();
  }
}

// A scan's ideas and things to consider join the lists, newest first.
// Nothing already there is cleared: only the writer dismisses, and what they
// dismissed never comes back.
function aiApplyCreative(found) {
  const c = aiCreative();
  const dismissed = new Set(c.dismissed);
  const now = new Date().toISOString();
  let changed = false;
  for (const list of ['ideas', 'considerations']) {
    const texts = (found[list] || []).map((x) => String(typeof x === 'object' && x ? x.text || x.idea || '' : x).trim()).filter(Boolean);
    if (!texts.length) continue;
    const seen = new Set(c[list].map((it) => it.fp));
    const fresh = [];
    for (const text of texts) {
      const fp = aiFingerprint(aiNorm(text));
      if (dismissed.has(fp) || seen.has(fp) || fresh.length >= AI_CREATIVE_MAX) continue;
      seen.add(fp);
      fresh.push({ id: aiNewId(list), text, fp, pinned: false, at: now });
    }
    c[list] = [...fresh, ...c[list]];
    changed = true;
  }
  if (changed) c.updatedAt = now;
}

// ---- Creative, right away ----

// What "Get things moving" reads, Core, Notes and the Outline always beside
// it. 'changed': the pages written since Creative last read, with the rest of
// their chapters (nothing new: the chapter the writer is in). 'whole': the
// whole book. What can't fit the max context is the changed pages alone, or
// a sample: the opening, then paragraphs taken evenly from the rest.
function aiCreativeParagraphs(scope, paras, room) {
  const size = (list) => list.reduce((n, p) => n + NeoAI.estimateTokens('[' + p.id + '] ' + p.text) + 1, 0);
  if (scope === 'whole') return aiSampleParagraphs(paras, room);
  const fresh = aiFreshIn(aiCreative().scanMark, paras);
  let chapters = new Set(fresh.map((p) => p.chId));
  if (!fresh.length && paras.length) {
    const here = paras.some((p) => p.chId === currentChapterId) ? currentChapterId : paras[paras.length - 1].chId;
    chapters = new Set([here]);
  }
  const around = paras.filter((p) => chapters.has(p.chId));
  if (size(around) <= room) return around;
  return aiSampleParagraphs(fresh.length ? fresh : around, room);
}

async function aiReadCreative({ priority = 5, scope = 'changed' } = {}) {
  if (aiBusy() || !aiData || !book) return;
  const bookId = book.id;
  aiCreativeRunning = true;
  renderAiTab();
  aiSay(t('Reading for ideas…'));
  try {
    const paras = aiBookParagraphs();
    const notes = await aiNotesText();
    if (!book || book.id !== bookId || aiDataBook !== bookId) return;
    const known = aiCreativeKnown();
    const maxContext = aiMaxContext();
    const maxTokens = Math.min(4096, Math.floor(maxContext / 4));
    const bare = NeoAI.buildPrompt({
      task: AI_CREATIVE_TASK, core: aiData.core, instructions: aiData.instructions, outline: aiOutlineText(), notes, known,
      paragraphs: [], maxContext, reserve: maxTokens
    });
    const room = Math.max(0, maxContext - maxTokens - bare.tokens - 100);
    const text = await aiAsk({ task: AI_CREATIVE_TASK, paragraphs: aiCreativeParagraphs(scope, paras, room), known, notes, priority, maxTokens });
    if (!book || book.id !== bookId || aiDataBook !== bookId) return;
    aiApplyCreative(NeoAI.parseJSON(text));
    aiCreative().scanMark = aiMarkOf(paras);
    aiCreative().scannedAt = new Date().toISOString();
    aiSave();
    aiSay('');
  } catch (err) {
    if (book && book.id === bookId) aiSay(err.cancelled ? '' : t('Couldn’t read the book: {error}', { error: err.message }), !err.cancelled);
  } finally {
    aiCreativeRunning = false;
    if (book && book.id === bookId && currentTab === 'ai') renderAiTab();
  }
}

// ---- the section ----

function renderAiCreative(body) {
  const c = aiCreative();
  const busy = aiBusy();
  const off = busy || !aiConn || !aiConn.url ? ' disabled' : '';
  const wrap = document.createElement('div');
  wrap.className = 'ai-creative';
  const list = (key, title) => {
    const items = c[key].slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
    return `<section class="ai-creative-list" data-list="${key}">
      <h4 class="ai-label">${t(title)}</h4>
      ${items.length ? `<ul class="ai-cards">${items.map((it) => `
        <li class="ai-card${it.pinned ? ' pinned' : ''}" data-id="${escHtml(it.id)}" tabindex="0">
          <p>${escHtml(it.text)}</p>
          <span class="ai-card-acts">
            <button type="button" class="ai-link${it.pinned ? ' shown' : ''}" data-act="pin" aria-pressed="${!!it.pinned}">${it.pinned ? t('Pinned') : t('Pin')}</button>
            <button type="button" class="ai-link" data-act="dismiss">${t('Dismiss')}</button>
          </span>
        </li>`).join('')}</ul>` : ''}
    </section>`;
  };
  const any = c.ideas.length || c.considerations.length;
  wrap.innerHTML = `
    <div class="ai-entity-top"><span class="ai-split-btn"><button type="button" class="btn-quiet ai-detect"${off}>${busy ? t('Reading…') : t('Get things moving')}</button><button type="button" class="btn-quiet ai-detect ai-detect-more" aria-haspopup="menu" aria-label="${escHtml(t('Choose what to read'))}" title="${escHtml(t('Choose what to read'))}"${off}>▾</button></span>
      ${c.updatedAt ? `<span class="ai-when">${t('Last read {when}', { when: new Date(c.updatedAt).toLocaleString(NeoI18n.getLocale(), { dateStyle: 'medium', timeStyle: 'short' }) })}</span>` : ''}</div>
    ${any ? list('ideas', tk('Ideas')) + list('considerations', tk('Things to consider'))
      : `<p class="ai-empty">${t('Nothing yet. Get things moving reads what you’ve written since the last time, with your notes and outline, and suggests ideas and things to consider. New pages are read every so often by themselves.')}</p>`}`;
  body.appendChild(wrap);
  wrap.querySelector('.ai-detect').onclick = () => aiReadCreative();
  wrap.querySelector('.ai-detect-more').onclick = async (e) => {
    const bookId = book.id;
    const r = e.currentTarget.getBoundingClientRect();
    const scope = await popMenu(r.left, r.bottom + 4, [
      { label: t('What changed since the last read'), value: 'changed' },
      { label: t('The whole book'), value: 'whole' }
    ], { title: t('Read') });
    if (scope && book && book.id === bookId) aiReadCreative({ scope });
  };
  wrap.querySelectorAll('.ai-card [data-act]').forEach((b) => {
    b.onclick = () => {
      const key = b.closest('[data-list]').dataset.list;
      const id = b.closest('.ai-card').dataset.id;
      const it = c[key].find((x) => x.id === id);
      if (!it) return;
      if (b.dataset.act === 'pin') {
        it.pinned = !it.pinned;
        it.at = new Date().toISOString();
      } else {
        c[key] = c[key].filter((x) => x.id !== id);
        c.dismissed = [...c.dismissed, it.fp || aiFingerprint(aiNorm(it.text))].slice(-AI_DISMISSED_MAX);
        c.dismissedText = [...(c.dismissedText || []), it.text].slice(-30);
      }
      aiSave();
      renderAiTab();
    };
  });
}
