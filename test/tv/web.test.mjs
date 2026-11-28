// The TV's own browser relay (tv-web.mjs): a computer's commands reach the TV, the TV's pictures reach the computer.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { create, cleanWebCommand } from '../../tv-web.mjs'

const send = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
const readBody = req => new Promise(ok => { let d = ''; req.on('data', c => (d += c)); req.on('end', () => { try { ok(JSON.parse(d || '{}')) } catch { ok({}) } }) })

async function serve() {
  const route = create()
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    if (!(await route(url, req, res, { send, readBody }))) send(res, 404, {})
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  return { base: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() }
}
const j = (base, p, body) => fetch(base + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('commands are cleaned', () => {
  assert.deepEqual(cleanWebCommand({ type: 'go', url: 'example.com' }), { type: 'go', url: 'https://example.com/' })
  assert.equal(cleanWebCommand({ type: 'go', url: 'cats with hats' }).url, 'https://www.google.com/search?q=cats%20with%20hats')
  assert.equal(cleanWebCommand({ type: 'go', url: 'javascript:alert(1)' }), null)
  assert.equal(cleanWebCommand({ type: 'go', url: 'https://a:b@example.com/' }), null)
  assert.equal(cleanWebCommand({ type: 'tap', x: 2, y: 0.5 }), null)
  assert.deepEqual(cleanWebCommand({ type: 'tap', x: 0.25, y: 0.5 }), { type: 'tap', x: 0.25, y: 0.5 })
  assert.equal(cleanWebCommand({ type: 'key', key: 'F12' }), null)
  assert.equal(cleanWebCommand({ type: 'rm' }), null)
})

test('a computer drives the TV browser, and sees it', async () => {
  const { base, close } = await serve()
  try {
    // Not open on the TV: only a page to go to is taken (it opens the browser there by the TV's own line).
    assert.equal((await j(base, '/api/tv/web/cmd', { type: 'back' })).status, 409)
    assert.equal((await (await j(base, '/api/tv/web/status')).json()).open, false)

    const first = await (await j(base, '/api/tv/web/next?wait=0')).json()
    assert.equal(first.cmds.length, 0)
    await j(base, '/api/tv/web/state', { open: true, url: 'https://example.com/', title: 'Example', canBack: true })
    const st = await (await j(base, '/api/tv/web/status')).json()
    assert.equal(st.open, true); assert.equal(st.url, 'https://example.com/'); assert.equal(st.canBack, true)

    // The TV waits; a command wakes it.
    const waiting = j(base, `/api/tv/web/next?after=${first.seq}&wait=5`).then(r => r.json())
    await new Promise(r => setTimeout(r, 100))
    assert.equal((await (await j(base, '/api/tv/web/cmd', { type: 'tap', x: 0.5, y: 0.5 })).json()).ok, true)
    const got = await waiting
    assert.deepEqual(got.cmds, [{ type: 'tap', x: 0.5, y: 0.5 }])

    // Pictures: only JPEGs, and a watcher gets the newest.
    assert.equal((await fetch(base + '/api/tv/web/frame', { method: 'POST', body: Buffer.from('nope') })).status, 400)
    const watcher = fetch(base + '/api/tv/web/frame?after=0')
    await new Promise(r => setTimeout(r, 100))
    // The TV hears someone is watching.
    assert.equal((await (await j(base, `/api/tv/web/next?after=${got.seq}&wait=0`)).json()).watch, true)
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
    assert.equal((await fetch(base + '/api/tv/web/frame', { method: 'POST', body: jpg })).status, 200)
    const r = await watcher
    assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg'); assert.equal(r.headers.get('x-frame'), '1')
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), jpg)

    // Closed on the TV: commands stop.
    await j(base, '/api/tv/web/state', { open: false })
    assert.equal((await j(base, '/api/tv/web/cmd', { type: 'reload' })).status, 409)
  } finally { close() }
})

test('a hub that started again takes an open TV browser as open, and asks where it is', async () => {
  const { base, close } = await serve()
  try {
    // The TV's browser, polling as it was before the restart (its last count is ahead of this hub's).
    const first = await (await j(base, '/api/tv/web/next?after=40&wait=0')).json()
    assert.equal(first.hello, true)
    const st = await (await j(base, '/api/tv/web/status')).json()
    assert.equal(st.live, true)
    assert.equal((await j(base, '/api/tv/web/cmd', { type: 'reload' })).status, 200)
    // It says where it is: no more asking.
    await j(base, '/api/tv/web/state', { open: true, url: 'https://example.com/' })
    assert.equal((await (await j(base, `/api/tv/web/next?after=${first.seq}&wait=0`)).json()).hello, undefined)
    // Behind another app it says it's gone, and stays gone while it keeps listening.
    await j(base, '/api/tv/web/state', { open: false })
    await j(base, `/api/tv/web/next?after=${first.seq}&wait=0`)
    assert.equal((await (await j(base, '/api/tv/web/status')).json()).live, false)
  } finally { close() }
})

test('a TV browser that was killed (it stops asking) isn\'t taken as open', async () => {
  const { base, close } = await serve()
  try {
    const first = await (await j(base, '/api/tv/web/next?wait=0')).json()
    await j(base, '/api/tv/web/state', { open: true, url: 'https://example.com/' })
    const ac = new AbortController()
    const waiting = fetch(`${base}/api/tv/web/next?after=${first.seq}&wait=20`, { signal: ac.signal }).catch(() => {})
    await new Promise(r => setTimeout(r, 3300))
    assert.equal((await (await j(base, '/api/tv/web/status')).json()).live, true)
    ac.abort(); await waiting
    await new Promise(r => setTimeout(r, 100))
    assert.equal((await (await j(base, '/api/tv/web/status')).json()).live, false)
    // A page to go to then opens it again, by the TV's usual line.
    assert.equal((await (await j(base, '/api/tv/web/cmd', { type: 'go', url: 'example.com' })).json()).opened, true)
  } finally { close() }
})

test('a browser that just opened does not get the commands meant for the one before (a "close" would shut it)', async () => {
  const { base, close } = await serve()
  try {
    const first = await (await j(base, '/api/tv/web/next?wait=0')).json()
    await j(base, '/api/tv/web/state', { open: true, url: 'https://example.com/' })
    const waiting = j(base, `/api/tv/web/next?after=${first.seq}&wait=5`).then(r => r.json())
    await new Promise(r => setTimeout(r, 100))
    await j(base, '/api/tv/web/cmd', { type: 'close' })
    await waiting
    await j(base, '/api/tv/web/state', { open: false })
    // The next browser asks with no count.
    const fresh = await (await j(base, '/api/tv/web/next?wait=0')).json()
    assert.deepEqual(fresh.cmds, [])
  } finally { close() }
})
