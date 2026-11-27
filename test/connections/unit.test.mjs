// Connections: per-app access, the activity log and the gateway's tool search (connections.mjs).
// Offline: a stand-in MCP server on this computer, and the hub's state in a temporary folder. No secrets file is written.
//   node --test test/connections/
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { create, accessOf, mayUse, searchTools, logActivity, readActivity, CALLERS, GATEWAY_CALLERS } from '../../connections.mjs'

const MARK = 'PARAM-VALUE-THAT-MUST-NOT-BE-LOGGED-42'

// A stand-in remote MCP server: one read tool and one write tool. It counts the calls it gets.
function fakeMcp() {
  const calls = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', d => { body += d })
    req.on('end', () => {
      const j = JSON.parse(body || '{}')
      if (j.id === undefined) { res.writeHead(202); return res.end() }
      let result = {}
      if (j.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } }
      if (j.method === 'tools/list') result = { tools: [
        { name: 'list_invoices', description: 'List invoices for a customer', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { customer: { type: 'string' } } } },
        { name: 'send_invoice', description: 'Send an invoice by email', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } },
      ] }
      if (j.method === 'tools/call') { calls.push(j.params); result = { content: [{ type: 'text', text: `ran ${j.params.name}` }] } }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result }))
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}/mcp` })))
}

// The hub's route with a request from this computer, or from another device on the network.
function harness(dir) {
  const route = create({ here: dir, stateFile: path.join(dir, 'connections.json'), activityFile: path.join(dir, 'activity.log') })
  const ask = async (method, p, body, { local = true, headers = {} } = {}) => {
    const url = new URL(`http://127.0.0.1:3100${p}`)
    const req = { method, url: p, headers: { host: local ? '127.0.0.1:3100' : 'hub.example:3100', ...headers }, socket: { remoteAddress: local ? '127.0.0.1' : '192.168.1.50' } }
    let status = 0, out = null
    const res = { setHeader() {}, writeHead() {}, end() {} }
    await route(url, req, res, { send: (_, s, b) => { status = s; out = b }, readBody: async () => body || {} })
    return { status, body: out }
  }
  return { ask, log: path.join(dir, 'activity.log') }
}

// A connected MCP connection, written straight into the state file, so nothing goes to secrets.json.
function seed(dir, url) {
  const id = 'custom-fakebill'
  fs.writeFileSync(path.join(dir, 'connections.json'), JSON.stringify({
    custom: [{ id, kind: 'mcp', transport: 'http', name: 'Fake Billing', url, host: new URL(url).host, auth: { type: 'none' } }],
    status: { [id]: { at: Date.now(), ok: true, account: '' } },
    tools: { [id]: [
      { id: 'list_invoices', label: 'List invoices for a customer', readOnly: true, schema: { type: 'object' } },
      { id: 'send_invoice', label: 'Send an invoice by email', readOnly: false, schema: { type: 'object' } },
    ] },
  }))
  return id
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hub-conn-'))

test('access: the Hub Assistant may use everything until revoked; the gateway’s apps nothing until allowed', () => {
  assert.deepEqual(Object.keys(CALLERS), ['assistant', 'claude', 'chatgpt', 'openbot'])
  assert.deepEqual(GATEWAY_CALLERS, ['claude', 'chatgpt', 'openbot'])
  const st = { access: { assistant: { slack: 'revoked' }, claude: { stripe: 'allow' }, chatgpt: { stripe: 'nonsense' } } }
  assert.equal(accessOf(st, 'assistant', 'gmail'), 'allow')
  assert.equal(accessOf(st, 'assistant', 'slack'), 'revoked')
  assert.equal(accessOf(st, 'claude', 'stripe'), 'allow')
  assert.equal(accessOf(st, 'claude', 'gmail'), 'none')
  assert.equal(accessOf(st, 'chatgpt', 'stripe'), 'none', 'a value that isn’t allow or revoked counts as never chosen')
  assert.equal(mayUse(st, 'openbot', 'stripe'), false)
  assert.equal(mayUse(st, 'hub', 'slack'), true, 'the hub’s own pages aren’t an app')
  assert.equal(mayUse({}, 'assistant', 'x'), true)
})

test('search: every word has to match; the tool’s own name counts most', () => {
  const tools = [
    { connection: 'stripe-mcp', connectionName: 'Stripe (MCP)', action: 'list_invoices', label: 'List invoices' },
    { connection: 'stripe-mcp', connectionName: 'Stripe (MCP)', action: 'create_customer', label: 'Create a customer' },
    { connection: 'gmail-mcp', connectionName: 'Gmail (MCP)', action: 'search_threads', label: 'Search email threads, including invoices' },
  ]
  assert.deepEqual(searchTools(tools, 'invoices').map(t => t.action), ['list_invoices', 'search_threads'])
  assert.deepEqual(searchTools(tools, 'stripe invoice').map(t => t.action), ['list_invoices'], 'invoice finds invoices')
  assert.deepEqual(searchTools(tools, 'email').map(t => t.action), ['search_threads'])
  assert.deepEqual(searchTools(tools, 'nothing here'), [])
  assert.equal(searchTools(tools, '').length, 3, 'no words: the first ones')
  assert.equal(searchTools(tools, '', 1).length, 1)
})

test('log: one line per call with names and outcomes, newest first, and only the fields it allows', () => {
  const dir = tmp(), file = path.join(dir, 'a.log')
  logActivity(file, { caller: 'claude', connection: 'stripe', action: 'list', kind: 'read', result: 'ok' })
  logActivity(file, { caller: 'chatgpt', connection: 'gmail', action: 'send', result: 'refused', reason: 'app not allowed', params: { to: MARK }, key: MARK })
  const got = readActivity(file)
  assert.equal(got.length, 2)
  assert.equal(got[0].caller, 'chatgpt')
  assert.equal(got[0].reason, 'app not allowed')
  assert.ok(got[0].at && !Number.isNaN(Date.parse(got[0].at)))
  assert.ok(!fs.readFileSync(file, 'utf8').includes(MARK), 'params and keys never reach the log')
  assert.equal(readActivity(file, 1).length, 1)
  assert.deepEqual(readActivity(path.join(dir, 'missing.log')), [])
})

test('calls: refused until the app is allowed, then run, logged and marked as used; Revoke takes it back', async () => {
  const fake = await fakeMcp(), dir = tmp()
  try {
    const id = seed(dir, fake.url)
    const { ask, log } = harness(dir)

    // Before: Claude can't see or call it. The Hub Assistant can.
    assert.equal((await ask('GET', '/api/connections/tools?q=invoice&caller=claude')).body.tools.length, 0)
    assert.equal((await ask('GET', '/api/connections/tools?q=invoice&caller=assistant')).body.tools.length, 2)
    let r = await ask('POST', '/api/connections/call', { caller: 'claude', connection: id, action: 'list_invoices', params: { customer: MARK } })
    assert.equal(r.status, 403)
    assert.match(r.body.error, /Claude isn’t allowed to use Fake Billing/)
    assert.equal(fake.calls.length, 0)

    // Allowed from the page.
    r = await ask('POST', '/api/connections/access', { caller: 'claude', connection: id, allow: true })
    assert.equal(r.body.ok, true)
    assert.equal(r.body.connections.find(c => c.id === id).apps.claude, 'allow')
    const found = (await ask('GET', '/api/connections/tools?q=list%20invoices&caller=claude')).body.tools
    assert.equal(found[0].action, 'list_invoices')
    assert.equal(found[0].write, false)
    assert.deepEqual(found[0].params, { type: 'object' })

    r = await ask('POST', '/api/connections/call', { caller: 'claude', connection: id, action: 'list_invoices', params: { customer: MARK } })
    assert.equal(r.status, 200)
    assert.match(r.body.data, /ran list_invoices/)
    assert.equal(fake.calls.length, 1)
    const view = (await ask('GET', '/api/connections')).body.connections.find(c => c.id === id)
    assert.equal(view.usedBy, 'Claude')
    assert.ok(Date.now() - view.usedAt < 60e3)

    // A write from a gateway app always asks, even when changes are set to Allow. The Hub Assistant's doesn't then.
    await ask('POST', `/api/connections/${id}/permission`, { write: 'allow' })
    r = await ask('POST', '/api/connections/call', { caller: 'claude', connection: id, action: 'send_invoice', params: { to: MARK } })
    assert.equal(r.status, 428)
    assert.equal(r.body.needsConfirmation, true)
    assert.equal(fake.calls.length, 1, 'nothing ran before the card')
    const waiting = (await ask('GET', '/api/connections/asks')).body.asks
    assert.equal(waiting.length, 1)
    assert.equal(waiting[0].caller, 'claude')
    assert.match(waiting[0].what, /^Claude: /)
    r = await ask('POST', '/api/connections/call', { caller: 'assistant', connection: id, action: 'send_invoice', params: { to: 'a@example.com' } })
    assert.equal(r.status, 200)
    assert.equal(fake.calls.length, 2)

    // Revoke all: Claude's card goes, and the next call is refused.
    r = await ask('POST', '/api/connections/access', { caller: 'claude', all: true, allow: false })
    assert.equal(r.body.connections.find(c => c.id === id).apps.claude, 'revoked')
    assert.equal((await ask('GET', '/api/connections/asks')).body.asks.length, 0)
    r = await ask('POST', '/api/connections/call', { caller: 'claude', connection: id, action: 'list_invoices' })
    assert.equal(r.status, 403)

    // The Hub Assistant revoked on one connection.
    await ask('POST', '/api/connections/access', { caller: 'assistant', connection: id, allow: false })
    assert.equal((await ask('POST', '/api/connections/call', { caller: 'assistant', connection: id, action: 'list_invoices' })).status, 403)
    const agent = (await ask('GET', '/api/connections/agent?caller=assistant')).body.connections.find(c => c.id === id)
    assert.equal(agent.allowed, false)
    assert.equal(agent.reads, undefined)

    // The log: every call, in order, with no params.
    const lines = readActivity(log, 50).reverse()
    assert.deepEqual(lines.map(l => `${l.caller} ${l.action} ${l.result}`), [
      'claude list_invoices refused',
      'claude list_invoices ok',
      'claude send_invoice asked',
      'assistant send_invoice ok',
      'claude send_invoice denied',
      'claude list_invoices refused',
      'assistant list_invoices refused',
    ])
    assert.equal(lines[0].reason, 'app not allowed')
    assert.equal(lines[2].kind, 'write')
    assert.ok(!fs.readFileSync(log, 'utf8').includes(MARK))
    const shown = (await ask('GET', '/api/connections/activity?limit=2')).body.activity
    assert.equal(shown.length, 2)
    assert.equal(shown[0].caller, 'assistant')
  } finally { fake.server.close() }
})

test('the gateway’s doors only open on this computer, and unknown apps are refused', async () => {
  const fake = await fakeMcp(), dir = tmp()
  try {
    const id = seed(dir, fake.url)
    const { ask, log } = harness(dir)
    assert.equal((await ask('GET', '/api/connections/tools?q=invoice', null, { local: false })).status, 403)
    let r = await ask('POST', '/api/connections/call', { caller: 'assistant', connection: id, action: 'list_invoices' }, { local: false })
    assert.equal(r.status, 403)
    assert.match(r.body.error, /only call connections from this computer/)
    r = await ask('POST', '/api/connections/call', { caller: 'mallory', connection: id, action: 'list_invoices' })
    assert.equal(r.status, 403)
    assert.equal((await ask('GET', '/api/connections/tools?caller=mallory')).status, 403)
    assert.equal(fake.calls.length, 0)
    assert.deepEqual(readActivity(log).map(l => l.reason), ['unknown app', 'not from this computer'])
    // Reading turned off hides its tools from the search, and refuses the call.
    await ask('POST', `/api/connections/${id}/permission`, { read: 'off' })
    assert.deepEqual((await ask('GET', '/api/connections/tools?caller=assistant')).body.tools.map(t => t.action), ['send_invoice'])
    assert.equal((await ask('POST', '/api/connections/call', { caller: 'assistant', connection: id, action: 'list_invoices' })).status, 403)
    assert.equal(readActivity(log, 1)[0].reason, 'reading off')
  } finally { fake.server.close() }
})

test('through the gateway, a request has to name one of its apps: never the hub’s own page, never the Hub Assistant', async () => {
  const fake = await fakeMcp(), dir = tmp()
  try {
    const id = seed(dir, fake.url)
    const { ask, log } = harness(dir)
    const gw = { headers: { 'x-hub-via': 'hub-gateway' } }
    // No caller: refused on both doors, though the same call from the hub's own page goes through.
    assert.equal((await ask('GET', '/api/connections/tools?q=invoice', null, gw)).status, 403)
    let r = await ask('POST', '/api/connections/call', { connection: id, action: 'list_invoices' }, gw)
    assert.equal(r.status, 403)
    assert.match(r.body.error, /has to name its app/)
    // An app that isn't one of the gateway's, even one Connections knows.
    assert.equal((await ask('GET', '/api/connections/tools?caller=assistant', null, gw)).status, 403)
    assert.equal((await ask('POST', '/api/connections/call', { caller: 'assistant', connection: id, action: 'list_invoices' }, gw)).status, 403)
    assert.equal((await ask('POST', '/api/connections/call', { caller: 'mallory', connection: id, action: 'list_invoices' }, gw)).status, 403)
    assert.equal(fake.calls.length, 0)
    assert.deepEqual(readActivity(log).map(l => `${l.caller} ${l.reason}`), ['mallory gateway without its app', 'assistant gateway without its app', 'gateway gateway without its app'])
    // Named and allowed, it goes through.
    await ask('POST', '/api/connections/access', { caller: 'openbot', connection: id, allow: true })
    assert.equal((await ask('GET', '/api/connections/tools?q=invoice&caller=openbot', null, gw)).body.tools.length, 2)
    assert.equal((await ask('POST', '/api/connections/call', { caller: 'openbot', connection: id, action: 'list_invoices' }, gw)).status, 200)
    assert.equal(fake.calls.length, 1)
    // Without the header, the hub's own page still has its rights.
    assert.equal((await ask('POST', '/api/connections/call', { connection: id, action: 'list_invoices' })).status, 200)
  } finally { fake.server.close() }
})

test('remote MCP manifests: each signs in through the browser, or needs no sign-in, and has its server address', () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..', 'connections')
  const ids = ['stripe-mcp', 'supabase-mcp', 'cloudflare-mcp', 'slack-mcp', 'airtable-mcp', 'twilio-mcp', 'calcom-mcp', 'zernio-mcp', 'gmail-mcp', 'google-calendar-mcp', 'google-drive-mcp']
  for (const id of ids) {
    const m = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'))
    assert.equal(m.id, id)
    assert.equal(m.auth.type, 'mcp')
    assert.match(m.mcp.url, /^https:\/\//)
    if (id !== 'twilio-mcp') assert.equal(m.auth.signIn.kind, 'mcpOauth', id)
    for (const f of m.auth.fields) assert.ok(!('value' in f), 'no value ships in a manifest')
  }
  const g = JSON.parse(fs.readFileSync(path.join(dir, 'gmail-mcp.json'), 'utf8'))
  assert.equal(g.auth.signIn.shareClient, 'google')
  assert.equal(g.auth.signIn.extra.access_type, 'offline')
})
