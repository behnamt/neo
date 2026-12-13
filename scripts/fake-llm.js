'use strict';

// A stand-in for the writer's model server, for the AI tests: it answers
// GET /v1/models and POST /v1/chat/completions (OpenAI-compatible) and
// POST /v1/messages (Anthropic-compatible) on 127.0.0.1. `answer(req)`
// decides each reply's text; every request is kept in `requests`.

const http = require('node:http');

function startFakeLlm({ models = [{ id: 'tiny', context_length: 8192 }, { id: 'big' }], answer = () => '{"ok":true}', delayMs = 0, status = 200 } = {}) {
  const requests = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null };
      requests.push(entry);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      inFlight--;
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (status !== 200) return send(status, { error: { message: 'nope' } });
      if (req.method === 'GET' && req.url === '/v1/models') return send(200, { data: models });
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        return send(200, { choices: [{ message: { role: 'assistant', content: await answer(entry) } }], usage: { prompt_tokens: 1 } });
      }
      if (req.method === 'POST' && req.url === '/v1/messages') {
        return send(200, { content: [{ type: 'text', text: await answer(entry) }], usage: { input_tokens: 1 } });
      }
      send(404, { error: { message: 'no such route' } });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        get maxInFlight() { return maxInFlight; },
        close: () => new Promise((resolve) => server.close(resolve))
      });
    });
  });
}

module.exports = { startFakeLlm };
