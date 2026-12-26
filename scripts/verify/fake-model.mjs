// A stand-in for an OpenAI-compatible model server, so the chat journey needs
// no account or key. It answers with one invented draft, then one closing line.
import { createServer } from 'node:http';

export const DRAFT_NAME = 'Invented snacks';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-private-network': 'true',
};

function sse(res, delta, finish) {
  res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`);
  res.end('data: [DONE]\n\n');
}

function draftCall(system) {
  const ids = [...system.matchAll(/id="([^"]+)" name="/g)].map((m) => m[1]);
  const args = {
    assistantText: 'Here is one draft.',
    drafts: [
      {
        description: DRAFT_NAME,
        amountMinor: 1200,
        currency: 'USD',
        rateToBase: 1,
        payerId: ids[0],
        splitMode: 'even',
        split: ids.map((memberId) => ({ memberId, value: 1 })),
        unresolvedNames: [],
      },
    ],
  };
  const fn = { name: 'submit_drafts', arguments: JSON.stringify(args) };
  return { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: fn }] };
}

export async function startFakeModel() {
  const requests = [];
  const server = createServer((req, res) => {
    if (req.method === 'OPTIONS') return res.writeHead(204, CORS).end();
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push({ headers: req.headers, body });
      if (body.messages.some((m) => m.role === 'tool')) sse(res, { content: 'Done.' }, 'stop');
      else sse(res, draftCall(body.messages[0].content), 'tool_calls');
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1/chat/completions`,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
