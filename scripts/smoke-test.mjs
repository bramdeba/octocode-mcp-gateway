// MCP smoke test for a built gateway image. Runs *inside* the container, so it
// talks to supergateway directly on 127.0.0.1:UPSTREAM_PORT and needs no auth:
//
//   docker run -d --name smoke -e AUTHKIT_DOMAIN=https://example.invalid \
//     -e MCP_RESOURCE_URL=http://localhost -e GITHUB_TOKEN=smoke-test <image>
//   docker exec -i smoke node --input-type=module - < scripts/smoke-test.mjs
//
// supergateway (--stateful) only spawns octocode-mcp when a session is
// initialized, so a container whose octocode-mcp crashes on import still
// listens on its port and passes Cloud Run's startup probe. This script opens a
// real MCP session and lists the tools, which fails in that case.
// Exits 0 on success, 1 on failure.

const PORT = process.env.UPSTREAM_PORT || 3000;
const URL = `http://127.0.0.1:${PORT}/mcp`;
const EXPECTED_TOOL = 'ghSearchCode';
const DEADLINE = Date.now() + 120_000;

function fail(msg) {
  console.error(`SMOKE TEST FAILED: ${msg}`);
  process.exit(1);
}

// Streamable HTTP answers with either JSON or an SSE stream; take the first
// JSON-RPC message from whichever arrives.
async function readMessage(res) {
  const text = await res.text();
  if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
    const data = text.split('\n').find((l) => l.startsWith('data:'));
    if (!data) throw new Error(`no data in SSE response: ${text.slice(0, 500)}`);
    return JSON.parse(data.slice(5));
  }
  return JSON.parse(text);
}

async function rpc(body, sessionId) {
  const res = await fetch(URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  return res;
}

// 1. Wait for supergateway to listen.
for (;;) {
  try {
    await fetch(URL, { method: 'GET', signal: AbortSignal.timeout(2_000) });
    break;
  } catch {
    if (Date.now() > DEADLINE) fail(`nothing listening on ${URL} after 120s`);
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

// 2. Initialize a session (this is what spawns octocode-mcp).
const initRes = await rpc({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'smoke-test', version: '1.0.0' },
  },
});
if (!initRes.ok) fail(`initialize returned HTTP ${initRes.status}: ${await initRes.text()}`);
const sessionId = initRes.headers.get('mcp-session-id');
const init = await readMessage(initRes).catch((e) => fail(`initialize: ${e.message}`));
if (!init.result?.serverInfo) fail(`initialize returned no serverInfo: ${JSON.stringify(init)}`);
console.log(`initialize ok: ${init.result.serverInfo.name} ${init.result.serverInfo.version}`);

await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId);

// 3. List tools.
const listRes = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, sessionId);
if (!listRes.ok) fail(`tools/list returned HTTP ${listRes.status}: ${await listRes.text()}`);
const list = await readMessage(listRes).catch((e) => fail(`tools/list: ${e.message}`));
const names = (list.result?.tools || []).map((t) => t.name);
if (!names.includes(EXPECTED_TOOL)) {
  fail(`${EXPECTED_TOOL} not in tools/list: ${JSON.stringify(list).slice(0, 1000)}`);
}
console.log(`tools/list ok: ${names.length} tools (${names.join(', ')})`);
process.exit(0);
