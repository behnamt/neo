'use strict';

// ai-client.js: where requests may go, the two protocols, reading answers,
// how much fits in one request, and at most a few requests at a time.

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');
const NeoAI = require('../ai-client.js');
const { startFakeLlm } = require('./fake-llm.js');

describe('where requests may go', () => {
  test('the /v1 root, whichever way the address is typed', () => {
    assert.equal(NeoAI.apiBase('http://localhost:11434'), 'http://localhost:11434/v1');
    assert.equal(NeoAI.apiBase('http://localhost:11434/v1/'), 'http://localhost:11434/v1');
    assert.equal(NeoAI.apiBase('192.168.1.20:8080'), 'http://192.168.1.20:8080/v1');
    assert.equal(NeoAI.apiBase(''), '');
  });

  test('plain http only at home', () => {
    for (const h of ['localhost', '127.0.0.1', '10.0.0.5', '172.20.1.1', '192.168.1.20', '100.101.102.103', 'studio.local', 'box.tail1234.ts.net', '[::1]', 'fd12:3456::1', 'studio']) {
      assert.ok(NeoAI.isPrivateHost(h), h);
    }
    for (const h of ['8.8.8.8', '172.32.0.1', '100.128.0.1', 'api.openai.com', 'example.com']) {
      assert.ok(!NeoAI.isPrivateHost(h), h);
    }
    assert.ok(NeoAI.checkEndpoint('http://192.168.1.20:11434').ok);
    assert.ok(NeoAI.checkEndpoint('https://api.example.com').ok);
    assert.equal(NeoAI.checkEndpoint('http://api.example.com').ok, false);
    assert.equal(NeoAI.checkEndpoint('ftp://192.168.1.2').ok, false);
    assert.equal(NeoAI.checkEndpoint('').ok, false);
  });
});

describe('talking to the server', () => {
  test('OpenAI-compatible: models, then one request', async () => {
    const llm = await startFakeLlm({ answer: () => '<think>hmm</think>{"tense":"past"}' });
    try {
      const models = await NeoAI.listModels({ protocol: 'openai', url: llm.url, apiKey: 'k1' });
      assert.deepEqual(models.map((m) => [m.id, m.context]), [['big', null], ['tiny', 8192]]);
      assert.equal(llm.requests[0].headers.authorization, 'Bearer k1');
      const out = await NeoAI.complete({ protocol: 'openai', url: llm.url, apiKey: 'k1', model: 'tiny', system: 'S', user: 'U' });
      assert.equal(out.text, '{"tense":"past"}');
      const sent = llm.requests[1];
      assert.equal(sent.url, '/v1/chat/completions');
      assert.deepEqual(sent.body.messages, [{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }]);
      assert.equal(sent.body.model, 'tiny');
    } finally { await llm.close(); }
  });

  test('Anthropic-compatible: its headers and its shape', async () => {
    const llm = await startFakeLlm({ answer: () => 'hello' });
    try {
      await NeoAI.listModels({ protocol: 'anthropic', url: llm.url, apiKey: 'k2' });
      assert.equal(llm.requests[0].headers['x-api-key'], 'k2');
      assert.ok(llm.requests[0].headers['anthropic-version']);
      const out = await NeoAI.complete({ protocol: 'anthropic', url: llm.url, apiKey: 'k2', model: 'm', system: 'S', user: 'U' });
      assert.equal(out.text, 'hello');
      const sent = llm.requests[1];
      assert.equal(sent.url, '/v1/messages');
      assert.equal(sent.body.system, 'S');
      assert.deepEqual(sent.body.messages, [{ role: 'user', content: 'U' }]);
    } finally { await llm.close(); }
  });

  test('a refusal says what the server said', async () => {
    const llm = await startFakeLlm({ status: 401 });
    try {
      await assert.rejects(NeoAI.listModels({ protocol: 'openai', url: llm.url }), /401: nope/);
    } finally { await llm.close(); }
  });

  test('a cancelled request stops', async () => {
    const llm = await startFakeLlm({ delayMs: 300 });
    try {
      const ctl = new AbortController();
      const p = NeoAI.complete({ protocol: 'openai', url: llm.url, model: 'm', user: 'U', signal: ctl.signal });
      setTimeout(() => ctl.abort(), 20);
      await assert.rejects(p, (err) => err.name === 'AbortError');
    } finally { await llm.close(); }
  });
});

describe('reading answers', () => {
  test('JSON inside fences, chatter or thinking', () => {
    assert.deepEqual(NeoAI.parseJSON('Sure!\n```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(NeoAI.parseJSON('<think>{"no":1}</think>Here: {"a":[1,2]} done'), { a: [1, 2] });
    assert.deepEqual(NeoAI.parseJSON('[{"n":"x"}]'), [{ n: 'x' }]);
    assert.throws(() => NeoAI.parseJSON('no json here'));
  });
});

describe('how much fits', () => {
  test('the cap comes down to what the model holds', () => {
    assert.equal(NeoAI.effectiveMaxContext(0, null), 256000);
    assert.equal(NeoAI.effectiveMaxContext(256000, 32768), 32768);
    assert.equal(NeoAI.effectiveMaxContext(16000, 32768), 16000);
  });

  test('labeled sections, and whole paragraphs until the cap', () => {
    const paragraphs = Array.from({ length: 40 }, (_, i) => ({ id: 'p' + i, text: 'word '.repeat(100) }));
    const p = NeoAI.buildPrompt({
      task: 'Find the characters.',
      core: { pov: 'third', povCharacters: ['Ana'], tense: 'past', genre: 'Mystery' },
      instructions: 'British spelling.',
      outline: 'Chapter 1: the body.',
      notes: 'Ana hates rain.',
      paragraphs,
      maxContext: 6000,
      reserve: 1000
    });
    assert.equal(p.system, 'Find the characters.');
    for (const tag of ['core', 'author_instructions', 'outline', 'notes', 'manuscript']) assert.match(p.user, new RegExp(`<${tag}>[\\s\\S]*</${tag}>`), tag);
    assert.match(p.user, /Point of view: third person \(Ana\)/);
    assert.ok(p.user.indexOf('<outline>') < p.user.indexOf('<manuscript>'));
    assert.ok(p.tokens <= 5000, String(p.tokens));
    assert.ok(p.sent.length > 0 && p.left.length > 0);
    assert.deepEqual([...p.sent, ...p.left], paragraphs.map((x) => x.id));
    assert.match(p.user, /\[p0\] word/);
  });

  test('long notes and outline give way to the prose', () => {
    const p = NeoAI.buildPrompt({ task: 'T', outline: 'line\n'.repeat(5000), notes: 'note\n'.repeat(5000), paragraphs: [{ id: 'a', text: 'Hello.' }], maxContext: 4000, reserve: 500 });
    assert.ok(p.trimmed.outline && p.trimmed.notes);
    assert.deepEqual(p.sent, ['a']);
    assert.ok(p.tokens <= 3500);
  });

  test('batches cover every paragraph once, in order', () => {
    const paragraphs = Array.from({ length: 25 }, (_, i) => ({ id: 'p' + i, text: 'x'.repeat(700) }));
    const b = NeoAI.batches(paragraphs, { task: 'T', maxContext: 2000, reserve: 200 });
    assert.ok(b.length > 1);
    assert.deepEqual(b.flat().map((p) => p.id), paragraphs.map((p) => p.id));
    assert.throws(() => NeoAI.batches([{ id: 'x', text: 'y'.repeat(10000) }], { task: 'T', maxContext: 1000, reserve: 100 }), /too small/);
  });
});

describe('a few at a time', () => {
  test('never more than the limit, higher priority first', async () => {
    const q = NeoAI.createQueue(2);
    let now = 0;
    let most = 0;
    const order = [];
    const job = (name, ms) => async () => { now++; most = Math.max(most, now); order.push(name); await new Promise((resolve) => setTimeout(resolve, ms)); now--; return name; };
    const all = [
      q.run(job('a', 30)), q.run(job('b', 30)),
      q.run(job('low', 5), { priority: 0 }), q.run(job('high', 5), { priority: 5 })
    ];
    assert.deepEqual(await Promise.all(all), ['a', 'b', 'low', 'high']);
    assert.equal(most, 2);
    assert.deepEqual(order.slice(2), ['high', 'low']);
  });

  test('a job called off before it starts never runs', async () => {
    const q = NeoAI.createQueue(1);
    const ctl = new AbortController();
    let ran = false;
    const first = q.run(() => new Promise((resolve) => setTimeout(resolve, 20)));
    const second = q.run(() => { ran = true; }, { signal: ctl.signal });
    ctl.abort();
    await first;
    await assert.rejects(second, (e) => e.name === 'AbortError');
    assert.equal(ran, false);
  });

  test('four requests in flight against a real server', async () => {
    const llm = await startFakeLlm({ delayMs: 40 });
    try {
      const q = NeoAI.createQueue(4);
      await Promise.all(Array.from({ length: 10 }, () => q.run(() => NeoAI.complete({ protocol: 'openai', url: llm.url, model: 'm', user: 'U' }))));
      assert.equal(llm.maxInFlight, 4);
    } finally { await llm.close(); }
  });
});

describe('ai.json on two devices', () => {
  const T1 = '2026-12-13T10:00:00.000Z';
  const T2 = '2026-12-13T11:00:00.000Z';
  const T3 = '2026-12-13T12:00:00.000Z';

  test('Core: the newer value of each field stands', () => {
    const local = { core: { genre: 'Fantasy', tense: 'past', at: { genre: T3, tense: T1 }, edited: { genre: T3 } } };
    const disk = { core: { genre: 'Horror', tense: 'present', at: { genre: T1, tense: T2 }, edited: {} } };
    const m = NeoAI.mergeSidecar(local, disk);
    assert.equal(m.core.genre, 'Fantasy');
    assert.equal(m.core.edited.genre, T3);
    assert.equal(m.core.tense, 'present');
  });

  test('the model and the writer’s instructions: the newer stands', () => {
    const m = NeoAI.mergeSidecar({ model: 'a', instructions: 'mine', at: { model: T1, instructions: T3 } },
      { model: 'b', instructions: 'theirs', at: { model: T2, instructions: T2 } });
    assert.equal(m.model, 'b');
    assert.equal(m.instructions, 'mine');
  });

  test('entries from both devices survive; the newer copy of one stands; a deleted one stays deleted', () => {
    const local = { characters: { items: [{ id: 'a', name: 'Ann', updatedAt: T1 }, { id: 'b', name: 'Bo', editedAt: T3 }], deleted: { x: T2 }, scanMark: { c1: ['1'] }, scannedAt: T1 } };
    const disk = { characters: { items: [{ id: 'b', name: 'Bob', updatedAt: T2 }, { id: 'c', name: 'Cy', updatedAt: T2 }, { id: 'x', name: 'Gone', updatedAt: T3 }], scanMark: { c1: ['2'] }, scannedAt: T2 } };
    const c = NeoAI.mergeSidecar(local, disk).characters;
    assert.deepEqual(c.items.map((i) => i.name).sort(), ['Ann', 'Bo', 'Cy']);
    assert.deepEqual(c.scanMark, { c1: ['2'] });
    assert.equal(c.scannedAt, T2);
    assert.ok(c.deleted.x);
  });

  test('Creative: both devices’ items stay, dismissed ideas stay gone, the newer scan mark stands', () => {
    const local = { creative: { updatedAt: T1, scannedAt: T1, scanMark: { c: ['1'] }, dismissed: ['fpD'], ideas: [{ id: 'p', text: 'pinned here', fp: 'fpP', pinned: true }, { id: 'o', text: 'old', fp: 'fpO' }], considerations: [] } };
    const disk = { creative: { updatedAt: T2, scannedAt: T2, scanMark: { c: ['2'] }, dismissed: [], ideas: [{ id: 'n', text: 'new', fp: 'fpN' }, { id: 'd', text: 'dismissed here', fp: 'fpD' }], considerations: [{ id: 'k', text: 'k', fp: 'fpK' }] } };
    const c = NeoAI.mergeSidecar(local, disk).creative;
    assert.deepEqual(c.ideas.map((i) => i.id).sort(), ['n', 'o', 'p']);
    assert.deepEqual(c.scanMark, { c: ['2'] });
    assert.deepEqual(c.considerations.map((i) => i.id), ['k']);
    assert.deepEqual(c.dismissed, ['fpD']);
    assert.equal(c.updatedAt, T2);
  });

  test('nothing on disk: this device’s copy as it is', () => {
    const local = { core: {} };
    assert.equal(NeoAI.mergeSidecar(local, null), local);
  });
});
