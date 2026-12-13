'use strict';

// NEO — AI client: talking to the writer's own language model.
//
// The writer points NEO at a model server of their own (usually on this
// computer or the home network): an OpenAI-compatible endpoint (llama.cpp,
// Ollama, LM Studio, vLLM…) or an Anthropic-compatible one. This file knows
// how to list its models, send one request and read the answer, how much
// text fits in one request (the max context), how to lay a request out in
// labeled sections, and how to keep at most a few requests in flight.
//
// Plain JavaScript with no Electron in it: the desktop runs it in the main
// process (main.js, behind window.neo.ai), Pocket will run it inside its
// bridge, and the tests run it in Node. It is handed a fetch to use.
//
// It never decides what to ask: the AI tab's sections (app/ai-*.js) do.

(function (root) {
  const DEFAULT_MAX_CONTEXT = 256000;
  const DEFAULT_RESERVE = 4096; // tokens kept free for the answer
  const ANTHROPIC_VERSION = '2023-06-01';
  const REQUEST_TIMEOUT_MS = 10 * 60 * 1000; // local models can be slow

  // ---- where the server is ----

  // The writer types "http://192.168.1.20:11434" or ".../v1"; requests go to
  // the /v1 root either way.
  function apiBase(url) {
    let u = String(url || '').trim().replace(/\/+$/, '');
    if (!u) return '';
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'http://' + u;
    if (!/\/v1$/i.test(u)) u += '/v1';
    return u;
  }

  // Plain http is only for addresses that never leave home: this computer,
  // the local network, a Tailscale network. Anything else must be https.
  function isPrivateHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return false;
    if (h === 'localhost' || /\.(localhost|local|lan|home\.arpa|internal|ts\.net)$/.test(h)) return true;
    const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
      const [a, b] = [Number(v4[1]), Number(v4[2])];
      return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
        (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
    }
    if (h.includes(':')) return h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
    return !h.includes('.'); // a bare machine name on the network ("studio")
  }

  // { ok, base } or { ok: false, error } (English; the window translates)
  function checkEndpoint(url) {
    const base = apiBase(url);
    if (!base) return { ok: false, error: 'No endpoint' };
    let parsed;
    try { parsed = new URL(base); } catch { return { ok: false, error: 'Not a web address' }; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, error: 'Not a web address' };
    if (parsed.protocol === 'http:' && !isPrivateHost(parsed.hostname)) {
      return { ok: false, error: 'Use https:// for an address outside your own network' };
    }
    return { ok: true, base };
  }

  function headersFor(protocol, apiKey) {
    const h = { 'Content-Type': 'application/json' };
    if (protocol === 'anthropic') {
      h['anthropic-version'] = ANTHROPIC_VERSION;
      if (apiKey) h['x-api-key'] = apiKey;
    } else if (apiKey) {
      h.Authorization = 'Bearer ' + apiKey;
    }
    return h;
  }

  async function request(fetchImpl, url, init, signal) {
    const timer = new AbortController();
    const t = setTimeout(() => timer.abort(), REQUEST_TIMEOUT_MS);
    const onAbort = () => timer.abort();
    if (signal) { if (signal.aborted) timer.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    try {
      const res = await fetchImpl(url, { ...init, signal: timer.signal });
      const text = await res.text();
      if (!res.ok) {
        let msg = text;
        try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error)) || j.message || text; } catch { /* plain text */ }
        const err = new Error('The model server answered ' + res.status + (msg ? ': ' + String(msg).slice(0, 300) : ''));
        err.status = res.status;
        throw err;
      }
      try { return JSON.parse(text); } catch { throw new Error('The model server did not answer in JSON'); }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        const e = new Error(signal && signal.aborted ? 'Cancelled' : 'The model server took too long');
        e.name = signal && signal.aborted ? 'AbortError' : 'TimeoutError';
        throw e;
      }
      throw err;
    } finally {
      clearTimeout(t);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  // ---- the models ----

  // The context a server says a model holds, under whichever name it uses
  function reportedContext(m) {
    const c = m && (m.context_length || m.max_context_length || m.max_model_len || m.context_window ||
      m.max_input_tokens || (m.meta && (m.meta.n_ctx || m.meta.n_ctx_train)));
    return Number(c) > 0 ? Number(c) : null;
  }

  // [{ id, name, context }] sorted by name
  async function listModels({ protocol, url, apiKey, fetch: fetchImpl, signal }) {
    const ep = checkEndpoint(url);
    if (!ep.ok) throw new Error(ep.error);
    const body = await request(fetchImpl || fetch, ep.base + '/models', { method: 'GET', headers: headersFor(protocol, apiKey) }, signal);
    const raw = Array.isArray(body) ? body : Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
    const out = [];
    for (const m of raw) {
      const id = typeof m === 'string' ? m : m && (m.id || m.name || m.model);
      if (!id || out.some((o) => o.id === id)) continue;
      out.push({ id: String(id), name: String((m && m.display_name) || id), context: reportedContext(m) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---- one request ----

  // Thinking models write their reasoning inline; only the answer matters.
  function stripThinking(text) {
    return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
  }

  async function complete({ protocol, url, apiKey, model, system, user, maxTokens, temperature, fetch: fetchImpl, signal }) {
    const ep = checkEndpoint(url);
    if (!ep.ok) throw new Error(ep.error);
    if (!model) throw new Error('No model chosen');
    const f = fetchImpl || fetch;
    const max = Math.max(256, Math.round(maxTokens || DEFAULT_RESERVE));
    const temp = typeof temperature === 'number' ? temperature : 0.3;
    if (protocol === 'anthropic') {
      const body = await request(f, ep.base + '/messages', {
        method: 'POST',
        headers: headersFor(protocol, apiKey),
        body: JSON.stringify({ model, system: system || undefined, max_tokens: max, temperature: temp, messages: [{ role: 'user', content: user }] })
      }, signal);
      const text = (body.content || []).filter((c) => c && c.type === 'text').map((c) => c.text).join('');
      return { text: stripThinking(text), usage: body.usage || null };
    }
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: user });
    const body = await request(f, ep.base + '/chat/completions', {
      method: 'POST',
      headers: headersFor(protocol, apiKey),
      body: JSON.stringify({ model, messages, max_tokens: max, temperature: temp, stream: false })
    }, signal);
    const choice = body.choices && body.choices[0];
    const text = choice && choice.message ? choice.message.content : choice && choice.text;
    return { text: stripThinking(text), usage: body.usage || null };
  }

  // Models wrap JSON in fences or chat around it; take the outermost object
  // (or array) and read that.
  function parseJSON(text) {
    let s = stripThinking(text);
    const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1];
    const open = s.search(/[[{]/);
    if (open < 0) throw new Error('No JSON in the answer');
    const close = s[open] === '{' ? s.lastIndexOf('}') : s.lastIndexOf(']');
    if (close <= open) throw new Error('No JSON in the answer');
    return JSON.parse(s.slice(open, close + 1));
  }

  // ---- how much fits ----

  // No tokenizer ships with NEO: about 3.5 characters a token, which is on
  // the generous side for English prose, so an estimate errs toward fitting.
  function estimateTokens(text) {
    return Math.ceil(String(text || '').length / 3.5);
  }

  // The writer's cap, lowered to what the model says it holds
  function effectiveMaxContext(setting, reported) {
    const s = Number(setting) > 0 ? Number(setting) : DEFAULT_MAX_CONTEXT;
    return Number(reported) > 0 ? Math.min(s, Number(reported)) : s;
  }

  // ---- laying a request out ----

  // Every request about the book has the same shape: the task as the system
  // message, then labeled sections, so the model never mistakes the outline
  // or the notes for the prose.
  //
  //   buildPrompt({ task, core, instructions, outline, notes, known, paragraphs, maxContext, reserve })
  //     core:        { pov, povCharacters, tense, genre, style } (any may be empty)
  //     instructions: the writer's own words for every request
  //     outline, notes: plain text
  //     known:       plain text (characters or locations found so far)
  //     paragraphs:  [{ id, text }], the prose, in order
  //   → { system, user, tokens, sent: [ids], left: [ids], trimmed: { outline, notes } }
  //
  // The task, Core, the writer's instructions and what is known are always
  // sent whole. Outline and notes each get at most a quarter of what is
  // left, cut at a line. The prose gets the rest, in whole paragraphs; those
  // that don't fit are handed back in `left` for the next request.
  function coreText(core) {
    if (!core) return '';
    const lines = [];
    const pov = { first: 'first person', second: 'second person', third: 'third person', mixed: 'mixed' }[core.pov] || core.pov;
    if (pov) lines.push('Point of view: ' + pov + (core.povCharacters && core.povCharacters.length ? ' (' + core.povCharacters.join(', ') + ')' : ''));
    if (core.tense) lines.push('Tense: ' + core.tense);
    if (core.genre) lines.push('Genre: ' + core.genre);
    if (core.style) lines.push('Style of writing: ' + core.style);
    return lines.join('\n');
  }

  function section(tag, body) {
    return body && String(body).trim() ? '<' + tag + '>\n' + String(body).trim() + '\n</' + tag + '>' : '';
  }

  function cutToTokens(text, tokens) {
    const s = String(text || '').trim();
    if (estimateTokens(s) <= tokens) return { text: s, cut: false };
    const keep = Math.max(0, Math.floor(tokens * 3.5));
    let out = s.slice(0, keep);
    const nl = out.lastIndexOf('\n');
    if (nl > keep * 0.5) out = out.slice(0, nl);
    return { text: out.trim() ? out.trim() + '\n[…]' : '', cut: true };
  }

  function paragraphLine(p) {
    return '[' + p.id + '] ' + String(p.text || '').replace(/\s+/g, ' ').trim();
  }

  function buildPrompt({ task, core, instructions, outline, notes, known, paragraphs, maxContext, reserve }) {
    const limit = effectiveMaxContext(maxContext) - (reserve || DEFAULT_RESERVE);
    const system = String(task || '').trim();
    const fixed = [
      section('core', coreText(core)),
      section('author_instructions', instructions),
      section('known', known)
    ].filter(Boolean);
    let room = limit - estimateTokens(system) - estimateTokens(fixed.join('\n\n')) - 16;
    const quarter = Math.max(0, Math.floor(room / 4));
    const o = cutToTokens(outline, quarter);
    const n = cutToTokens(notes, quarter);
    const outlineS = section('outline', o.text);
    const notesS = section('notes', n.text);
    room -= estimateTokens(outlineS) + estimateTokens(notesS);
    const sent = [];
    const left = [];
    const lines = [];
    for (const p of paragraphs || []) {
      const line = paragraphLine(p);
      const cost = estimateTokens(line) + 1;
      if (!left.length && cost <= room - 8) { lines.push(line); sent.push(p.id); room -= cost; } else left.push(p.id);
    }
    const parts = [...fixed, outlineS, notesS, section('manuscript', lines.join('\n'))].filter(Boolean);
    const user = parts.join('\n\n');
    return { system, user, tokens: estimateTokens(system) + estimateTokens(user), sent, left, trimmed: { outline: o.cut, notes: n.cut } };
  }

  // Cut the prose into requests that each fit beside the fixed sections
  function batches(paragraphs, opts) {
    const out = [];
    let rest = (paragraphs || []).slice();
    while (rest.length) {
      const b = buildPrompt({ ...opts, paragraphs: rest });
      if (!b.sent.length) {
        const err = new Error('Max context is too small for even one paragraph');
        err.code = 'too-small';
        throw err;
      }
      out.push(rest.slice(0, b.sent.length));
      rest = rest.slice(b.sent.length);
    }
    return out;
  }

  // ---- a few at a time ----

  // At most `limit` jobs run at once; waiting jobs go by priority (higher
  // first), then in the order they came. A job whose signal is aborted
  // before it starts never runs.
  function createQueue(limit) {
    const max = Math.max(1, limit || 4);
    let running = 0;
    let seq = 0;
    const waiting = [];
    const next = () => {
      while (running < max && waiting.length) {
        waiting.sort((a, b) => b.priority - a.priority || a.seq - b.seq);
        const job = waiting.shift();
        if (job.signal && job.signal.aborted) { job.reject(abortError()); continue; }
        running++;
        Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => { running--; next(); });
      }
    };
    return {
      run(fn, { priority = 0, signal } = {}) {
        return new Promise((resolve, reject) => {
          waiting.push({ fn, priority, signal, resolve, reject, seq: seq++ });
          next();
        });
      },
      get running() { return running; },
      get waiting() { return waiting.length; }
    };
  }

  function abortError() {
    const e = new Error('Cancelled');
    e.name = 'AbortError';
    return e;
  }

  // ---- the sidecar on two devices ----
  //
  // A paragraph's (or an idea's) fingerprint: what it says, not where it sits
  function fingerprint(text) {
    let h = 0x811c9dc5;
    const s = String(text).replace(/\s+/g, ' ').trim();
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36);
  }

  // ISO times compare as strings; a missing one is oldest
  const later = (a, b) => String(a || '') > String(b || '');
  const maxTime = (...xs) => xs.reduce((m, x) => (later(x, m) ? x : m), '');
  const stampOf = (it) => maxTime(it && it.at, it && it.editedAt, it && it.updatedAt);

  // ai.json as this device holds it, and as another device left it on
  // disk: merged entry by entry, never last-write-wins. Every value carries
  // a time: the newer one stands. Deleted entries leave a mark so a sync
  // can't bring them back; dismissed ideas likewise.
  function mergeSidecar(local, disk) {
    if (!disk || typeof disk !== 'object') return local;
    if (!local || typeof local !== 'object') return disk;
    const out = { ...disk, ...local };

    const la = local.at || {};
    const da = disk.at || {};
    out.at = { ...da, ...la };
    for (const f of ['model', 'instructions']) {
      if (later(da[f], la[f])) { out[f] = disk[f]; out.at[f] = da[f]; }
    }

    const lc = local.core || {};
    const dc = disk.core || {};
    const fieldAt = (c, f) => (c.at && c.at[f]) || (c.edited && c.edited[f]) || c.detectedAt;
    const core = { ...dc, ...lc, at: {}, edited: {} };
    const fields = new Set([...Object.keys(lc), ...Object.keys(dc)].filter((k) => !['at', 'edited', 'detectedAt'].includes(k)));
    for (const f of fields) {
      const from = later(fieldAt(dc, f), fieldAt(lc, f)) ? dc : lc;
      core[f] = from[f];
      if (fieldAt(from, f)) core.at[f] = fieldAt(from, f);
      if (from.edited && from.edited[f]) core.edited[f] = from.edited[f];
    }
    core.detectedAt = maxTime(lc.detectedAt, dc.detectedAt) || undefined;
    out.core = core;

    for (const kind of ['characters', 'locations']) {
      if (local[kind] || disk[kind]) out[kind] = mergeEntities(local[kind], disk[kind]);
    }
    if (local.creative || disk.creative) out.creative = mergeCreative(local.creative, disk.creative);
    return out;
  }

  function mergeEntities(l, d) {
    l = l || {};
    d = d || {};
    const deleted = { ...(d.deleted || {}), ...(l.deleted || {}) };
    const byId = new Map();
    for (const it of l.items || []) byId.set(it.id, it);
    for (const it of d.items || []) {
      const mine = byId.get(it.id);
      if (!mine || later(stampOf(it), stampOf(mine))) byId.set(it.id, it);
    }
    const diskMark = later(d.scannedAt, l.scannedAt);
    return {
      ...d,
      ...l,
      items: [...byId.values()].filter((it) => !deleted[it.id]),
      deleted,
      scanMark: (diskMark ? d.scanMark : l.scanMark) || {},
      scannedAt: (diskMark ? d.scannedAt : l.scannedAt) || ''
    };
  }

  // Pinned items from both sides stay; of the rest, the newer scan's list
  // stands (a scan replaces only what isn't pinned)
  function mergeCreative(l, d) {
    l = l || {};
    d = d || {};
    const dismissed = [...new Set([...(d.dismissed || []), ...(l.dismissed || [])])];
    const gone = new Set(dismissed);
    const newer = later(d.updatedAt, l.updatedAt) ? d : l;
    const out = { ...d, ...l, dismissed, updatedAt: maxTime(l.updatedAt, d.updatedAt) };
    for (const list of ['ideas', 'considerations']) {
      const byId = new Map();
      for (const it of l[list] || []) byId.set(it.id, it);
      for (const it of d[list] || []) {
        const mine = byId.get(it.id);
        if (!mine || later(stampOf(it), stampOf(mine))) byId.set(it.id, it);
      }
      const current = new Set((newer[list] || []).map((it) => it.id));
      out[list] = [...byId.values()].filter((it) => (it.pinned || current.has(it.id)) && !gone.has(it.fp));
    }
    return out;
  }

  const api = {
    DEFAULT_MAX_CONTEXT, DEFAULT_RESERVE,
    apiBase, isPrivateHost, checkEndpoint,
    listModels, complete, parseJSON, stripThinking,
    estimateTokens, effectiveMaxContext, buildPrompt, batches, coreText,
    createQueue, fingerprint, mergeSidecar
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NeoAI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
