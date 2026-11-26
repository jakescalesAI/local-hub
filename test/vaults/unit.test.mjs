// Password vaults (vaults.mjs): 1Password through a stand-in `op`, Bitwarden through a stand-in `bw serve`.
// Offline, and no real vault is touched.   node --test test/vaults/
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { create, makeRef, parseRef, runTool } from '../../vaults.mjs'

const SECRET = 'sk-live-THIS-IS-THE-VALUE-1234567890'
const TOKEN = 'ops_' + 'x'.repeat(60)

// A stand-in for the op CLI: answers the few commands the hub sends, and records each one.
function fakeOp({ locked = false } = {}) {
  const calls = []
  const items = {
    it1: { id: 'it1', title: 'OpenAI', category: 'API_CREDENTIAL', fields: [{ id: 'credential', label: 'credential', type: 'CONCEALED', value: SECRET }, { id: 'totp', label: 'one-time password', type: 'OTP', value: 'otpauth://x' }, { id: 'empty', label: 'empty', type: 'STRING', value: '' }] },
    card: { id: 'card', title: 'Visa', category: 'CREDIT_CARD', fields: [{ id: 'ccnum', label: 'number', type: 'CREDIT_CARD_NUMBER', value: '4111111111111111' }] },
  }
  const run = async (command, args, opts) => {
    calls.push({ command, args, env: opts?.env || {} })
    const j = v => ({ code: 0, out: JSON.stringify(v), err: '' })
    if (locked && !opts?.env?.OP_SERVICE_ACCOUNT_TOKEN) return { code: 1, out: '', err: '[ERROR] account is not signed in' }
    const [a, b] = args
    if (a === 'whoami') return j({ email: 'owner@example.com', url: 'my.1password.com' })
    if (a === 'vault' && b === 'list') return j([{ id: 'v1', name: 'Private' }, { id: '-bad', name: 'flag-like' }])
    if (a === 'item' && b === 'list') return j(Object.values(items).map(i => ({ id: i.id, title: i.title, category: i.category, vault: { id: 'v1' } })))
    if (a === 'item' && b === 'get') return items[args[2]] ? j(items[args[2]]) : { code: 1, out: '', err: '[ERROR] item not found' }
    return { code: 1, out: '', err: 'unknown command' }
  }
  return { run, calls }
}

// The hub's own connections, as vaults.mjs reaches them over loopback.
function fakeHub({ echo = false } = {}) {
  const saves = []
  const call = async (p, body) => {
    if (p === '/api/connections') return { status: 200, body: { connections: [{ id: 'openai', name: 'OpenAI', fields: [{ name: 'token', label: 'API key', secret: true }] }, { id: 'nokey', name: 'No Key', fields: [] }] } }
    const m = /^\/api\/connections\/([a-z0-9-]+)\/save$/.exec(p)
    if (m) { saves.push({ id: m[1], body }); return { status: 200, body: { ok: true, message: echo ? `Connected with ${body.fields.token}` : 'Connected' } } }
    return { status: 404, body: {} }
  }
  return { call, saves }
}

function harness(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaults-'))
  let store = {}
  const route = create({ here: dir, stateFile: path.join(dir, 'config', 'vaults.json'), secrets: () => store, saveSecrets: p => { store = { ...store, ...p } }, ...opts })
  const ask = async (method, pathname, body) => {
    const url = new URL(`http://127.0.0.1${pathname}`)
    let got
    const handled = await route(url, { method }, {}, { send: (_r, status, b) => { got = { status, body: b } }, readBody: async () => body || {} })
    assert.equal(handled, true)
    return got
  }
  return { ask, dir, store: () => store, files: () => [fs.readFileSync(path.join(dir, 'config', 'vaults.json'), 'utf8'), (() => { try { return fs.readFileSync(path.join(dir, 'data', 'vault-uses.log'), 'utf8') } catch { return '' } })()] }
}

test('a vault reference names a value and never holds one; odd parts are refused', () => {
  const ref = makeRef({ provider: 'bitwarden', vault: 'personal', item: 'abc', field: 'field:API Key' })
  assert.equal(ref, 'vault:bitwarden/personal/abc/field%3AAPI%20Key')
  assert.deepEqual(parseRef(ref), { provider: 'bitwarden', vault: 'personal', item: 'abc', field: 'field:API Key' })
  for (const bad of ['', 'op://v/i/f', 'vault:nope/v/i/f', 'vault:onepassword/-v/i/f', 'vault:onepassword/v/i', 'vault:onepassword/v/i/f/g', 'vault:onepassword/v/%E0%A4%A/f']) assert.throws(() => parseRef(bad))
})

test('the manager tool runs with its arguments as a list, and a missing one says so', async () => {
  const ok = await runTool(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'a; echo hi'])
  assert.equal(ok.code, 0)
  assert.equal(ok.out, 'a; echo hi')
  const gone = await runTool('no-such-password-tool-xyz', ['whoami'])
  assert.equal(gone.missing, true)
})

test('1Password: added, ready, and names only from list to fields', async () => {
  const op = fakeOp(), h = harness({ runCommand: op.run, call: fakeHub().call })
  assert.equal((await h.ask('GET', '/api/vaults')).body.managers.find(m => m.id === 'onepassword').state, 'off')
  const added = await h.ask('POST', '/api/vaults/onepassword/add', { settings: { command: 'op' } })
  assert.equal(added.body.manager.state, 'ready')
  assert.equal(added.body.manager.account, 'owner@example.com')
  const vaults = await h.ask('GET', '/api/vaults/onepassword/vaults')
  assert.deepEqual(vaults.body.vaults, [{ id: 'v1', name: 'Private' }]) // a flag-like id never reaches op
  const items = await h.ask('GET', '/api/vaults/onepassword/items?vault=v1')
  assert.deepEqual(items.body.items.map(i => [i.name, i.refused]), [['OpenAI', false], ['Visa', true]])
  const fields = await h.ask('GET', '/api/vaults/onepassword/fields?vault=v1&item=it1')
  assert.deepEqual(fields.body.fields, [{ id: 'credential', label: 'credential', kind: 'secret' }]) // no OTP, nothing empty
  const card = await h.ask('GET', '/api/vaults/onepassword/fields?vault=v1&item=card')
  assert.equal(card.status, 403)
  for (const r of [vaults, items, fields, card]) assert.ok(!JSON.stringify(r).includes(SECRET) && !JSON.stringify(r).includes('4111'))
  assert.equal((await h.ask('GET', '/api/vaults/onepassword/items?vault=-rf')).body.ok, false)
  assert.ok(op.calls.every(c => c.args.at(-2) === '--format' && c.args.at(-1) === 'json'))
})

test('a value moves only on the card’s Allow, straight into the connection, and is shown nowhere', async () => {
  const op = fakeOp(), hub = fakeHub({ echo: true }), h = harness({ runCommand: op.run, call: hub.call })
  await h.ask('POST', '/api/vaults/onepassword/add', {})
  const ref = makeRef({ provider: 'onepassword', vault: 'v1', item: 'it1', field: 'credential' })
  const asked = await h.ask('POST', '/api/vaults/use', { ref, connection: 'openai' })
  assert.equal(asked.status, 428)
  assert.match(asked.body.what, /Put “OpenAI” \(credential\) from 1Password into OpenAI’s API key\?/)
  assert.equal(hub.saves.length, 0)
  const card = await h.ask('GET', `/api/vaults/confirm/${asked.body.id}`)
  assert.match(card.body.label, /1Password › Private › OpenAI › credential/)
  const done = await h.ask('POST', `/api/vaults/confirm/${asked.body.id}`, { allow: true })
  assert.equal(done.body.ok, true)
  assert.deepEqual(hub.saves, [{ id: 'openai', body: { fields: { token: SECRET } } }])
  // The service's own reply echoed the key: it still doesn't come back.
  assert.ok(!JSON.stringify(done).includes(SECRET))
  for (const f of h.files()) assert.ok(!f.includes(SECRET))
  assert.match(h.files()[1], /saved\t1Password\/Private\/OpenAI\/credential -> openai\.token/)
  const listed = await h.ask('GET', '/api/vaults')
  assert.equal(listed.body.links[0].connection, 'openai')
  assert.ok(!JSON.stringify(listed).includes(SECRET))
  // One answer per card.
  assert.equal((await h.ask('POST', `/api/vaults/confirm/${asked.body.id}`, { allow: true })).status, 404)
})

test('a No on the card reads nothing; refused items and missing fields never get a card', async () => {
  const op = fakeOp(), hub = fakeHub(), h = harness({ runCommand: op.run, call: hub.call })
  await h.ask('POST', '/api/vaults/onepassword/add', {})
  const ref = makeRef({ provider: 'onepassword', vault: 'v1', item: 'it1', field: 'credential' })
  const asked = await h.ask('POST', '/api/vaults/use', { ref, connection: 'openai' })
  const reads = op.calls.length
  const no = await h.ask('POST', `/api/vaults/confirm/${asked.body.id}`, { allow: false })
  assert.equal(no.body.allowed, false)
  assert.equal(hub.saves.length, 0)
  assert.equal(op.calls.length, reads)
  assert.match(h.files()[1], /denied/)
  assert.equal((await h.ask('POST', '/api/vaults/use', { ref: makeRef({ provider: 'onepassword', vault: 'v1', item: 'card', field: 'ccnum' }), connection: 'openai' })).status, 403)
  assert.equal((await h.ask('POST', '/api/vaults/use', { ref: makeRef({ provider: 'onepassword', vault: 'v1', item: 'it1', field: 'totp' }), connection: 'openai' })).status, 404)
  assert.equal((await h.ask('POST', '/api/vaults/use', { ref, connection: 'nokey' })).body.ok, false)
  assert.equal((await h.ask('POST', '/api/vaults/use', { ref, connection: 'gone' })).status, 404)
})

test('1Password service-account token: kept in secrets, handed only to op, never shown', async () => {
  const op = fakeOp({ locked: true }), h = harness({ runCommand: op.run, call: fakeHub().call })
  const first = await h.ask('POST', '/api/vaults/onepassword/add', {})
  assert.equal(first.body.manager.state, 'locked')
  assert.equal((await h.ask('POST', '/api/vaults/onepassword/token', { token: 'short' })).body.ok, false)
  const saved = await h.ask('POST', '/api/vaults/onepassword/token', { token: TOKEN })
  assert.equal(saved.body.manager.state, 'ready')
  assert.equal(saved.body.manager.token.saved, true)
  assert.equal(h.store().vaults.onepasswordServiceAccountToken, TOKEN)
  assert.equal(op.calls.at(-1).env.OP_SERVICE_ACCOUNT_TOKEN, TOKEN)
  const all = JSON.stringify(await h.ask('GET', '/api/vaults')) + h.files().join('')
  assert.ok(!all.includes(TOKEN))
  await h.ask('POST', '/api/vaults/onepassword/remove', {})
  assert.equal(h.store().vaults.onepasswordServiceAccountToken, undefined)
})

test('the assistant sees names only when allowed, and each field comes with its ref', async () => {
  const op = fakeOp(), h = harness({ runCommand: op.run, call: fakeHub().call })
  await h.ask('POST', '/api/vaults/onepassword/add', {})
  const view = (await h.ask('GET', '/api/vaults/agent')).body
  assert.deepEqual(view.managers.find(m => m.id === 'onepassword').vaults, [{ id: 'v1', name: 'Private' }])
  assert.equal(view.managers.find(m => m.id === 'bitwarden').added, false)
  const items = (await h.ask('GET', '/api/vaults/agent/items?provider=onepassword&vault=v1')).body.items
  assert.deepEqual(items.map(i => i.name), ['OpenAI']) // the card isn't offered at all
  const fields = (await h.ask('GET', '/api/vaults/agent/items?provider=onepassword&vault=v1&item=it1')).body.fields
  assert.equal(fields[0].ref, 'vault:onepassword/v1/it1/credential')
  await h.ask('POST', '/api/vaults/permission', { agentNames: false })
  assert.equal((await h.ask('GET', '/api/vaults/agent/items?provider=onepassword&vault=v1')).status, 403)
  assert.equal((await h.ask('GET', '/api/vaults/agent')).body.managers.find(m => m.id === 'onepassword').vaults, undefined)
})

test('Bitwarden: through bw serve on this computer only; cards refused; a stopped server says how to start it', async () => {
  const items = [
    { id: 'b1', name: 'GitHub token', type: 1, organizationId: null, login: { username: 'me', password: SECRET }, fields: [{ name: 'API Key', value: 'k-' + SECRET, type: 1 }] },
    { id: 'b2', name: 'Work thing', type: 1, organizationId: 'org1', login: { password: 'other' } },
    { id: 'b3', name: 'Card', type: 3, organizationId: null, card: { number: '4111111111111111' } },
  ]
  const server = http.createServer((req, res) => {
    const send = data => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ success: true, data })) }
    if (req.url === '/status') return send({ object: 'template', template: { status: 'unlocked', userEmail: 'owner@example.com' } })
    if (req.url === '/list/object/organizations') return send({ object: 'list', data: [{ id: 'org1', name: 'Work' }] })
    if (req.url === '/list/object/items') return send({ object: 'list', data: items })
    const m = /^\/object\/item\/(\w+)$/.exec(req.url)
    if (m && items.find(i => i.id === m[1])) return send(items.find(i => i.id === m[1]))
    res.statusCode = 404; res.end(JSON.stringify({ success: false, message: 'Not found.' }))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}`
  try {
    const hub = fakeHub(), h = harness({ call: hub.call, runCommand: async () => ({ code: 0, out: '{"status":"locked"}', err: '' }) })
    assert.equal((await h.ask('POST', '/api/vaults/bitwarden/add', { settings: { url: 'http://example.com:8087' } })).body.ok, false)
    const added = await h.ask('POST', '/api/vaults/bitwarden/add', { settings: { url } })
    assert.equal(added.body.manager.state, 'ready')
    assert.deepEqual((await h.ask('GET', '/api/vaults/bitwarden/vaults')).body.vaults.map(v => v.name), ['My vault', 'Work'])
    const mine = (await h.ask('GET', '/api/vaults/bitwarden/items?vault=personal')).body.items
    assert.deepEqual(mine.map(i => [i.name, i.refused]), [['GitHub token', false], ['Card', true]])
    const fields = await h.ask('GET', '/api/vaults/bitwarden/fields?vault=personal&item=b1')
    assert.deepEqual(fields.body.fields.map(f => f.id), ['username', 'password', 'field:API Key'])
    assert.ok(!JSON.stringify(fields).includes(SECRET) && !JSON.stringify(mine).includes(SECRET))
    assert.equal((await h.ask('GET', '/api/vaults/bitwarden/fields?vault=personal&item=b2')).status, 404) // in Work, not My vault
    const asked = await h.ask('POST', '/api/vaults/use', { ref: makeRef({ provider: 'bitwarden', vault: 'personal', item: 'b1', field: 'field:API Key' }), connection: 'openai' })
    assert.equal(asked.status, 428)
    await h.ask('POST', `/api/vaults/confirm/${asked.body.id}`, { allow: true })
    assert.equal(hub.saves[0].body.fields.token, 'k-' + SECRET)
  } finally { server.close() }
  // With bw serve stopped, bw itself says it's signed in but locked.
  const h2 = harness({ call: fakeHub().call, runCommand: async () => ({ code: 0, out: '{"status":"locked"}', err: '' }) })
  const stopped = await h2.ask('POST', '/api/vaults/bitwarden/add', { settings: { url } })
  assert.equal(stopped.body.manager.state, 'not-running')
  const none = harness({ call: fakeHub().call, runCommand: async () => ({ code: -1, missing: true, out: '', err: '' }) })
  assert.equal((await none.ask('POST', '/api/vaults/bitwarden/add', { settings: { url } })).body.manager.state, 'missing')
})

test('a manager that isn’t added can’t be read, and settings that aren’t paths are refused', async () => {
  const h = harness({ runCommand: fakeOp().run, call: fakeHub().call })
  assert.equal((await h.ask('GET', '/api/vaults/onepassword/vaults')).status, 409)
  assert.equal((await h.ask('POST', '/api/vaults/onepassword/add', { settings: { command: 'op & calc' } })).body.ok, false)
  assert.equal((await h.ask('POST', '/api/vaults/keepass/add', {})).status, 404)
  assert.equal((await h.ask('GET', '/api/vaults/confirm/' + 'a'.repeat(32))).status, 404)
  // The server hands every back-end its own `run` helper; that one must not stand in for the manager's tool.
  const h2 = harness({ run: () => { throw new Error('not this one') }, runCommand: fakeOp().run, call: fakeHub().call })
  assert.equal((await h2.ask('POST', '/api/vaults/onepassword/add', {})).body.manager.state, 'ready')
})
