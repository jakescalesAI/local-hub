// Cloud drives: finding the ones this computer syncs, and each signed-in drive against a fake of its service.
// Every account, token and file here is invented, and nothing leaves this computer. Run: node --test test/clouddrives/
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { Readable } from 'node:stream'
import { BASES, PROVIDERS, findMounted, parseMultistatus, providerFor, useStore, apiDrives, pageView } from '../../cloud-drives.mjs'
import { createFiles } from '../../files.mjs'

const TOKEN = 'tok-SENTINEL-4b1e9'
const PASSWORD = 'pw-SENTINEL-77aa1'
// The hub refuses folders under AppData, which is where Windows puts its temp folder.
const tempRoot = /[\\/]appdata[\\/]/i.test(os.tmpdir()) ? os.homedir() : os.tmpdir()
const dirs = []
const tempDir = () => { const d = fs.mkdtempSync(path.join(tempRoot, 'lh-cloud-unit-')); dirs.push(d); return d }

/* ---------- one fake server for every service ---------- */

const seen = [] // { method, url, auth }
const G = new Map() // Google files by id
const D = new Map() // Dropbox files by lower path
const M = new Map() // OneDrive items by path
const W = new Map() // WebDAV items by path ('' is the root folder)
let server, base
const readAll = async req => { const parts = []; for await (const c of req) parts.push(c); return Buffer.concat(parts) }
const sendJson = (res, code, v) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }

function google(req, res, u, body) {
  const p = u.pathname
  const meta = f => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: f.content ? String(f.content.length) : undefined, modifiedTime: f.modifiedTime, parents: f.parents })
  if (p === '/drive/v3/about') return sendJson(res, 200, { storageQuota: { limit: '1000', usage: '400' }, user: { emailAddress: 'someone@example.com' } })
  if (p === '/drive/v3/files' && req.method === 'GET') {
    const q = u.searchParams.get('q')
    const un = s => s.replace(/\\'/g, "'").replace(/\\\\/g, '\\')
    let m
    let list = [...G.values()].filter(f => !f.trashed)
    if ((m = /^'(.+?)' in parents and name = '((?:[^'\\]|\\.)*)' and trashed = false$/.exec(q))) list = list.filter(f => f.parents.includes(m[1]) && f.name === un(m[2]))
    else if ((m = /^'(.+?)' in parents and trashed = false$/.exec(q))) list = list.filter(f => f.parents.includes(m[1]))
    else if ((m = /^name contains '((?:[^'\\]|\\.)*)' and trashed = false$/.exec(q))) list = list.filter(f => f.name.includes(un(m[1])))
    return sendJson(res, 200, { files: list.map(meta) })
  }
  if (p === '/drive/v3/files' && req.method === 'POST') {
    const b = JSON.parse(body), id = `g${G.size + 1}`
    G.set(id, { id, name: b.name, mimeType: b.mimeType, parents: b.parents, modifiedTime: new Date().toISOString() })
    return sendJson(res, 200, { id })
  }
  if (p === '/upload/drive/v3/files' && req.method === 'POST') {
    const text = body.toString('latin1'), boundary = /boundary=(.+)$/.exec(req.headers['content-type'])[1]
    const [, metaPart, filePart] = text.split(`--${boundary}`)
    const metaJson = JSON.parse(metaPart.split('\r\n\r\n')[1])
    const content = Buffer.from(filePart.split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, ''), 'latin1')
    const id = `g${G.size + 1}`
    G.set(id, { id, name: metaJson.name, mimeType: 'text/plain', parents: metaJson.parents, content, modifiedTime: new Date().toISOString() })
    return sendJson(res, 200, { id })
  }
  let m = /^\/drive\/v3\/files\/([^/]+)(\/export)?$/.exec(p)
  if (m) {
    const id = decodeURIComponent(m[1]) === 'root' ? 'root' : decodeURIComponent(m[1]), f = G.get(id)
    if (id === 'root' && req.method === 'GET') return sendJson(res, 200, { id: 'root' })
    if (!f) return sendJson(res, 404, { error: { message: 'File not found' } })
    if (m[2]) { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end('%PDF-fake') }
    if (req.method === 'GET' && u.searchParams.get('alt') === 'media') { res.writeHead(200); return res.end(f.content || '') }
    if (req.method === 'GET') return sendJson(res, 200, meta(f))
    if (req.method === 'PATCH') {
      Object.assign(f, JSON.parse(body || '{}'))
      if (u.searchParams.get('addParents')) f.parents = [u.searchParams.get('addParents')]
      return sendJson(res, 200, { id })
    }
  }
  m = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(p)
  if (m && req.method === 'PATCH') { const f = G.get(m[1]); f.content = body; f.modifiedTime = new Date().toISOString(); return sendJson(res, 200, { modifiedTime: f.modifiedTime }) }
  sendJson(res, 404, { error: { message: `no fake for ${req.method} ${p}` } })
}

function dropbox(req, res, u, body) {
  const ep = u.pathname.replace(/^\/(2|c2)\//, '')
  const arg = req.headers['dropbox-api-arg'] ? JSON.parse(req.headers['dropbox-api-arg']) : JSON.parse(body.toString() || 'null')
  const md = f => ({ '.tag': f.dir ? 'folder' : 'file', name: f.name, path_display: f.path, path_lower: f.path.toLowerCase(), size: f.content?.length || 0, server_modified: '2026-11-20T10:00:00Z' })
  const kids = p => [...D.values()].filter(f => f.path.toLowerCase().startsWith(`${p.toLowerCase()}/`) && !f.path.slice(p.length + 1).includes('/'))
  const conflict = () => sendJson(res, 409, { error_summary: 'path/conflict/folder/..' })
  if (ep === 'users/get_space_usage') return sendJson(res, 200, { used: 100, allocation: { allocated: 2000 } })
  if (ep === 'files/list_folder') return sendJson(res, 200, { entries: kids(arg.path).map(md), has_more: false })
  if (ep === 'files/create_folder_v2') { if (D.has(arg.path.toLowerCase())) return conflict(); D.set(arg.path.toLowerCase(), { name: path.posix.basename(arg.path), path: arg.path, dir: true }); return sendJson(res, 200, { metadata: md(D.get(arg.path.toLowerCase())) }) }
  if (ep === 'files/move_v2') { const f = D.get(arg.from_path.toLowerCase()); if (D.has(arg.to_path.toLowerCase())) return conflict(); D.delete(arg.from_path.toLowerCase()); f.path = arg.to_path; f.name = path.posix.basename(arg.to_path); D.set(arg.to_path.toLowerCase(), f); return sendJson(res, 200, { metadata: md(f) }) }
  if (ep === 'files/delete_v2') { D.delete(arg.path.toLowerCase()); return sendJson(res, 200, {}) }
  if (ep === 'files/get_metadata') { const f = D.get(arg.path.toLowerCase()); return f ? sendJson(res, 200, md(f)) : sendJson(res, 409, { error_summary: 'path/not_found/' }) }
  if (ep === 'files/search_v2') return sendJson(res, 200, { matches: [...D.values()].filter(f => f.name.includes(arg.query)).map(f => ({ metadata: { metadata: md(f) } })) })
  if (ep === 'files/upload') {
    let p = arg.path
    if (D.has(p.toLowerCase()) && arg.mode === 'add') { if (!arg.autorename) return conflict(); p = p.replace(/(\.\w+)$/, ' (1)$1') }
    D.set(p.toLowerCase(), { name: path.posix.basename(p), path: p, content: body })
    return sendJson(res, 200, md(D.get(p.toLowerCase())))
  }
  if (ep === 'files/download') {
    const f = D.get(arg.path.toLowerCase())
    if (!f) return sendJson(res, 409, { error_summary: 'path/not_found/' })
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '')
    if (m) { res.writeHead(206, { 'content-range': `bytes ${m[1]}-${m[2]}/${f.content.length}`, 'dropbox-api-result': JSON.stringify(md(f)) }); return res.end(f.content.subarray(Number(m[1]), Number(m[2]) + 1)) }
    res.writeHead(200, { 'dropbox-api-result': JSON.stringify(md(f)) })
    return res.end(f.content)
  }
  sendJson(res, 404, { error_summary: `no fake for ${ep}` })
}

function graph(req, res, u, body) {
  const p = decodeURIComponent(u.pathname.replace(/^\/v1\.0/, ''))
  const it = (k, i) => ({ id: k || 'root', name: path.posix.basename(k), size: i.content?.length || 0, lastModifiedDateTime: '2026-11-20T10:00:00Z', ...(i.dir ? { folder: { childCount: [...M.keys()].filter(x => path.posix.dirname(x) === k).length } } : { file: {} }), parentReference: { path: `/drive/root:${path.posix.dirname(`/${k}`) === '/' ? '' : path.posix.dirname(`/${k}`)}` } })
  if (p === '/me/drive') return sendJson(res, 200, { quota: { total: 5000, remaining: 4000 }, owner: { user: { displayName: 'Someone' } } })
  let m = /^\/me\/drive\/root(?::\/(.*?):)?(\/children|\/content|\/search\(q='(.*)'\))?$/.exec(p)
  if (!m) return sendJson(res, 404, { error: { message: `no fake for ${p}` } })
  const key = m[1] || '', tail = m[2] || ''
  if (tail === '/children' && req.method === 'GET') return sendJson(res, 200, { value: [...M.entries()].filter(([k]) => (path.posix.dirname(k) === '.' ? '' : path.posix.dirname(k)) === key).map(([k, i]) => it(k, i)) })
  if (tail === '/children' && req.method === 'POST') {
    const b = JSON.parse(body), k = key ? `${key}/${b.name}` : b.name
    if (M.has(k)) return sendJson(res, 409, { error: { code: 'nameAlreadyExists', message: 'Name already exists' } })
    M.set(k, { dir: true }); return sendJson(res, 201, it(k, M.get(k)))
  }
  if (tail.startsWith('/search')) return sendJson(res, 200, { value: [...M.entries()].filter(([k]) => path.posix.basename(k).includes(m[3])).map(([k, i]) => it(k, i)) })
  if (tail === '/content' && req.method === 'PUT') {
    let k = key
    if (M.has(k) && u.searchParams.get('@microsoft.graph.conflictBehavior') === 'fail') return sendJson(res, 409, { error: { code: 'nameAlreadyExists', message: 'conflict' } })
    if (M.has(k) && u.searchParams.get('@microsoft.graph.conflictBehavior') === 'rename') k = k.replace(/(\.\w+)$/, ' 1$1')
    M.set(k, { content: body }); return sendJson(res, 201, it(k, M.get(k)))
  }
  if (tail === '/content') { const i = M.get(key); res.writeHead(200); return res.end(i.content) }
  if (!M.has(key) && key) return sendJson(res, 404, { error: { code: 'itemNotFound', message: 'not found' } })
  if (req.method === 'DELETE') { M.delete(key); res.writeHead(204); return res.end() }
  if (req.method === 'PATCH') {
    const b = JSON.parse(body), i = M.get(key)
    const to = b.name ? path.posix.join(path.posix.dirname(key), b.name).replace(/^\.\//, '') : `${b.parentReference.id === 'root' ? '' : `${b.parentReference.id}/`}${path.posix.basename(key)}`
    M.delete(key); M.set(to, i); return sendJson(res, 200, it(to, i))
  }
  return sendJson(res, 200, it(key, M.get(key) || { dir: true }))
}

function webdav(req, res, u, body) {
  const p = decodeURIComponent(u.pathname.replace(/^\/dav\/?/, '')).replace(/\/+$/, '')
  if (req.headers.authorization !== `Basic ${Buffer.from(`me:${PASSWORD}`).toString('base64')}`) { res.writeHead(401); return res.end() }
  const at = k => `/dav/${k.split('/').filter(Boolean).map(encodeURIComponent).join('/')}${W.get(k)?.dir && k ? '/' : ''}`
  const resp = k => `<d:response><d:href>${at(k)}</d:href><d:propstat><d:prop>${W.get(k).dir ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontentlength>${W.get(k).content.length}</d:getcontentlength>`}<d:getlastmodified>Fri, 20 Nov 2026 10:00:00 GMT</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
  const dest = () => decodeURIComponent(new URL(req.headers.destination).pathname.replace(/^\/dav\/?/, '')).replace(/\/+$/, '')
  if (req.method === 'PROPFIND') {
    if (!W.has(p)) { res.writeHead(404); return res.end() }
    const kids = req.headers.depth === '1' ? [...W.keys()].filter(k => k !== p && (path.posix.dirname(k) === '.' ? '' : path.posix.dirname(k)) === p) : []
    res.writeHead(207, { 'content-type': 'application/xml' })
    return res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${[p, ...kids].map(resp).join('')}</d:multistatus>`)
  }
  if (req.method === 'MKCOL') { if (W.has(p)) { res.writeHead(405); return res.end() } W.set(p, { dir: true }); res.writeHead(201); return res.end() }
  if (req.method === 'PUT') { if (req.headers['if-none-match'] === '*' && W.has(p)) { res.writeHead(412); return res.end() } W.set(p, { content: body }); res.writeHead(201); return res.end() }
  if (req.method === 'MOVE') { const to = dest(); if (W.has(to) && req.headers.overwrite === 'F') { res.writeHead(412); return res.end() } W.set(to, W.get(p)); W.delete(p); res.writeHead(201); return res.end() }
  if (req.method === 'GET') { const i = W.get(p); if (!i) { res.writeHead(404); return res.end() } res.writeHead(200); return res.end(i.content) }
  res.writeHead(405); res.end()
}

let tokenCalls = 0
before(async () => {
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), body = await readAll(req)
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '' })
    if (u.pathname === '/token') { tokenCalls++; return sendJson(res, 200, { access_token: 'tok-NEW-SENTINEL-0c2d', expires_in: 3600 }) }
    if (u.pathname.startsWith('/dav')) return webdav(req, res, u, body)
    if (/^\/(2|c2)\//.test(u.pathname)) return dropbox(req, res, u, body)
    if (u.pathname.startsWith('/v1.0')) return graph(req, res, u, body)
    return google(req, res, u, body)
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
  Object.assign(BASES, { google: base, graph: `${base}/v1.0`, dbxApi: `${base}/2`, dbxContent: `${base}/c2` })
})
after(() => { server?.close(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })

let saved = {}
const store = initial => { saved = structuredClone(initial); useStore({ accounts: () => saved, saveAccounts: v => { saved = structuredClone(v) }, hidden: () => [], saveHidden: () => {} }) }
const oauth = provider => ({ provider, label: PROVIDERS[provider].name, account: 'someone@example.com', clientId: 'client-1', clientSecret: 'cs-SENTINEL-91f0', _oauth: { accessToken: TOKEN, refreshToken: 'rt-SENTINEL-55e2', until: 0 } })
const head = (r, name, download, size, more) => r.writeHead(more?.['content-range'] ? 206 : 200, { ...more, name, 'content-length': size })
async function rawOf(p, rel, range) {
  const { PassThrough } = await import('node:stream')
  const out = new PassThrough()
  const parts = []
  out.on('data', c => parts.push(c))
  let code = 0, headers = {}
  out.writeHead = (c, h) => { code = c; headers = h }
  const ended = new Promise(r => out.on('end', r))
  await p.raw(rel, out, false, range, head)
  await ended
  return { code, headers, body: Buffer.concat(parts) }
}

/* ---------- tests ---------- */

test('finds the cloud folders Windows apps keep in sync', async () => {
  const home = tempDir(), appdata = tempDir(), box = path.join(home, 'Box')
  for (const d of ['OneDrive', 'OneDrive - Contoso', 'Dropbox', 'My Drive', 'Box', 'Documents']) fs.mkdirSync(path.join(home, d))
  const biz = path.join(home, 'Work Dropbox')
  fs.mkdirSync(biz)
  fs.mkdirSync(path.join(appdata, 'Dropbox'))
  fs.writeFileSync(path.join(appdata, 'Dropbox', 'info.json'), JSON.stringify({ personal: { path: path.join(home, 'Dropbox') }, business: { path: biz } }))
  const { folders } = await findMounted({ home, platform: 'win32', env: { OneDrive: path.join(home, 'OneDrive'), APPDATA: appdata } })
  const by = Object.fromEntries(folders.map(f => [f.label, f]))
  assert.deepEqual(Object.keys(by).sort(), ['Box', 'Dropbox', 'Dropbox (Business)', 'Google Drive', 'OneDrive', 'OneDrive - Contoso'])
  assert.equal(by.OneDrive.cloud, 'onedrive')
  assert.equal(by['Dropbox (Business)'].path, biz)
  assert.equal(by.Box.path, box)
  assert.equal(new Set(folders.map(f => f.id)).size, folders.length, 'ids are unique')
  assert.ok(folders.every(f => /^[A-Za-z][\w-]*$/.test(f.id)), 'ids fit a page path')
})

test('finds the cloud folders a Mac keeps under CloudStorage', async () => {
  const home = tempDir(), cs = path.join(home, 'Library', 'CloudStorage')
  for (const d of ['OneDrive-Personal', 'OneDrive-Contoso', 'GoogleDrive-someone@example.com/My Drive', 'Dropbox']) fs.mkdirSync(path.join(cs, d), { recursive: true })
  const { folders } = await findMounted({ home, platform: 'darwin', env: {} })
  const by = Object.fromEntries(folders.map(f => [f.label, f]))
  assert.deepEqual(Object.keys(by).sort(), ['Dropbox', 'Google Drive', 'OneDrive', 'OneDrive - Contoso'])
  assert.equal(by['Google Drive'].path, path.join(cs, 'GoogleDrive-someone@example.com', 'My Drive'))
})

test('reads WebDAV answers with any namespace prefix', () => {
  const l = parseMultistatus('<D:multistatus xmlns:D="DAV:"><D:response><D:href>/a/b%20c/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response><response><href>/a/x.txt</href><propstat><prop><getcontentlength>12</getcontentlength><getlastmodified>Fri, 20 Nov 2026 10:00:00 GMT</getlastmodified></prop></propstat></response></D:multistatus>')
  assert.equal(l.length, 2)
  assert.equal(l[0].dir, true)
  assert.equal(l[1].size, 12)
  assert.ok(l[1].mtime > 0)
})

test('WebDAV: browse, make, upload, rename, move, edit, download; never deletes', async () => {
  W.clear(); W.set('', { dir: true }); W.set('Docs', { dir: true }); W.set('Docs/hello.txt', { content: Buffer.from('hello there') })
  store({ dav: { provider: 'webdav', label: 'NAS', url: `${base}/dav/`, user: 'me', password: PASSWORD } })
  const p = providerFor('dav')
  assert.deepEqual((await p.list({ path: '' })).entries.map(e => [e.name, e.dir]), [['Docs', true]])
  assert.deepEqual((await p.list({ path: 'Docs' })).entries.map(e => [e.name, e.size]), [['hello.txt', 11]])
  assert.equal((await p.mkdir({ path: 'Docs', name: 'New Folder' })).path, 'Docs/New Folder')
  await assert.rejects(p.mkdir({ path: 'Docs', name: 'New Folder' }), { code: 409 })
  assert.equal((await p.upload({ path: 'Docs', name: 'ü.bin', body: Buffer.from([1, 2, 3]) })).path, 'Docs/ü.bin')
  await assert.rejects(p.upload({ path: 'Docs', name: 'ü.bin', body: Buffer.from([4]) }), { code: 409 })
  assert.equal((await p.upload({ path: 'Docs', name: 'hello.txt', body: Buffer.from('x'), rename: true })).path, 'Docs/hello (2).txt')
  assert.equal((await p.rename({ path: 'Docs/ü.bin', name: 'u.bin' })).path, 'Docs/u.bin')
  assert.deepEqual((await p.move({ paths: ['Docs/u.bin'], to: '' })).moved, ['u.bin'])
  const t = await p.text({ path: 'Docs/hello.txt' })
  assert.equal(t.text, 'hello there')
  await p.write({ path: 'Docs/hello.txt', text: 'changed', mtime: t.mtime })
  assert.equal(W.get('Docs/hello.txt').content.toString(), 'changed')
  assert.equal((await rawOf(p, 'Docs/hello.txt')).body.toString(), 'changed')
  await assert.rejects(p.delete({ paths: ['Docs/hello.txt'] }), /no bin/)
  assert.ok(W.has('Docs/hello.txt'))
  await assert.rejects(p.list({ path: '../etc' }), /isn’t allowed/)
})

test('Dropbox: browse, make, upload with a name past ASCII, move, delete to its own bin, part of a file', async () => {
  D.clear(); D.set('/photos', { name: 'Photos', path: '/Photos', dir: true }); D.set('/photos/a.jpg', { name: 'a.jpg', path: '/Photos/a.jpg', content: Buffer.from('0123456789') })
  store({ dropbox: oauth('dropbox') })
  const p = providerFor('dropbox')
  assert.deepEqual((await p.list({ path: '' })).entries.map(e => e.name), ['Photos'])
  assert.equal((await p.list({ path: 'Photos' })).entries[0].size, 10)
  assert.equal((await p.mkdir({ path: 'Photos', name: 'Trips' })).path, 'Photos/Trips')
  await assert.rejects(p.mkdir({ path: 'Photos', name: 'Trips' }), { code: 409 })
  assert.equal((await p.upload({ path: 'Photos', name: 'Café.txt', body: Buffer.from('ok') })).path, 'Photos/Café.txt')
  const sent = seen.filter(s => s.url.includes('files/upload')).at(-1)
  assert.ok(sent, 'the upload went to the content host')
  assert.deepEqual((await p.move({ paths: ['Photos/Café.txt'], to: 'Photos/Trips' })).moved, ['Photos/Trips/Café.txt'])
  const part = await rawOf(p, 'Photos/a.jpg', 'bytes=2-4')
  assert.equal(part.code, 206)
  assert.equal(part.body.toString(), '234')
  assert.equal((await p.search({ path: '', q: 'a.jp' })).results[0].path, 'Photos/a.jpg')
  const del = await p.delete({ paths: ['Photos/a.jpg'] })
  assert.equal(del.trash, 'Dropbox’s deleted files')
  assert.ok(seen.filter(s => s.url.startsWith('/2/') || s.url.startsWith('/c2/')).every(s => s.auth === `Bearer ${TOKEN}`))
  assert.deepEqual(await p.quota(), { size: 2000, free: 1900 })
})

test('Google Drive: folders by name, upload, rename, move, trash, Docs as PDF', async () => {
  G.clear()
  G.set('f1', { id: 'f1', name: 'Work', mimeType: 'application/vnd.google-apps.folder', parents: ['root'], modifiedTime: '2026-11-20T10:00:00Z' })
  G.set('f2', { id: 'f2', name: 'notes.txt', mimeType: 'text/plain', parents: ['f1'], content: Buffer.from('some notes'), modifiedTime: '2026-11-20T10:00:00Z' })
  G.set('f3', { id: 'f3', name: "Jake's plan", mimeType: 'application/vnd.google-apps.document', parents: ['f1'], modifiedTime: '2026-11-20T10:00:00Z' })
  store({ gdrive: oauth('gdrive') })
  const p = providerFor('gdrive')
  assert.deepEqual((await p.list({ path: '' })).entries.map(e => [e.name, e.dir]), [['Work', true]])
  const work = (await p.list({ path: 'Work' })).entries
  assert.deepEqual(work.map(e => e.name).sort(), ["Jake's plan", 'notes.txt'])
  assert.equal(work.find(e => e.name === "Jake's plan").google, 'document')
  assert.equal((await p.text({ path: 'Work/notes.txt' })).text, 'some notes')
  assert.equal((await p.upload({ path: 'Work', name: 'up.txt', body: Buffer.from('uploaded') })).path, 'Work/up.txt')
  assert.equal([...G.values()].find(f => f.name === 'up.txt').content.toString(), 'uploaded')
  await assert.rejects(p.upload({ path: 'Work', name: 'up.txt', body: Buffer.from('again') }), { code: 409 })
  assert.equal((await p.upload({ path: 'Work', name: 'up.txt', body: Buffer.from('again'), rename: true })).path, 'Work/up (2).txt')
  assert.equal((await p.rename({ path: 'Work/up.txt', name: 'down.txt' })).path, 'Work/down.txt')
  assert.equal((await p.mkdir({ path: '', name: 'Archive' })).path, 'Archive')
  assert.deepEqual((await p.move({ paths: ['Work/down.txt'], to: 'Archive' })).moved, ['Archive/down.txt'])
  assert.equal((await rawOf(p, "Work/Jake's plan")).body.toString(), '%PDF-fake')
  assert.equal((await p.delete({ paths: ['Archive/down.txt'] })).trash, 'Google Drive’s trash')
  assert.equal([...G.values()].find(f => f.name === 'down.txt').trashed, true, 'trashed, not erased')
  assert.equal((await p.search({ path: '', q: 'notes' })).results[0].path, 'Work/notes.txt')
  await assert.rejects(p.list({ path: 'Nope' }), { code: 404 })
})

test('OneDrive: browse by path, make, upload, rename, delete to its recycle bin', async () => {
  M.clear(); M.set('Docs', { dir: true }); M.set('Docs/a.txt', { content: Buffer.from('aaa') })
  store({ onedrive: oauth('onedrive') })
  const p = providerFor('onedrive')
  assert.deepEqual((await p.list({ path: '' })).entries.map(e => [e.name, e.dir, e.count]), [['Docs', true, 1]])
  assert.equal((await p.text({ path: 'Docs/a.txt' })).text, 'aaa')
  assert.equal((await p.mkdir({ path: 'Docs', name: 'Sub' })).path, 'Docs/Sub')
  await assert.rejects(p.mkdir({ path: 'Docs', name: 'Sub' }), { code: 409 })
  await assert.rejects(p.upload({ path: 'Docs', name: 'a.txt', body: Buffer.from('b') }), { code: 409 })
  assert.equal((await p.upload({ path: 'Docs', name: 'a.txt', body: Buffer.from('b'), rename: true })).path, 'Docs/a 1.txt')
  assert.equal((await p.rename({ path: 'Docs/a 1.txt', name: 'b.txt' })).path, 'Docs/b.txt')
  assert.equal((await p.search({ path: '', q: 'b.t' })).results[0].path, 'Docs/b.txt')
  assert.equal((await p.delete({ paths: ['Docs/b.txt'] })).trash, 'OneDrive’s recycle bin')
  assert.ok(!M.has('Docs/b.txt'))
})

test('an expired token is refreshed once and kept; the page never sees a token or password', async () => {
  PROVIDERS.dropbox.tokenUrl = `${base}/token`
  store({ dropbox: { ...oauth('dropbox'), _oauth: { accessToken: 'tok-OLD', refreshToken: 'rt-SENTINEL-55e2', until: Date.now() - 1000 } }, dav: { provider: 'webdav', label: 'NAS', url: `${base}/dav/`, user: 'me', password: PASSWORD } })
  D.clear(); D.set('/x', { name: 'x', path: '/x', dir: true })
  const before = tokenCalls
  await Promise.all([providerFor('dropbox').list({ path: '' }), providerFor('dropbox').list({ path: '' })])
  assert.equal(tokenCalls - before, 1, 'two calls at once refresh once')
  assert.equal(saved.dropbox._oauth.accessToken, 'tok-NEW-SENTINEL-0c2d')
  assert.equal(saved.dropbox._oauth.refreshToken, 'rt-SENTINEL-55e2', 'the refresh token stays when none comes back')
  const shown = JSON.stringify([await pageView(), apiDrives()])
  for (const s of ['tok-NEW-SENTINEL', 'rt-SENTINEL', 'cs-SENTINEL', PASSWORD]) assert.ok(!shown.includes(s), `${s} stays off the page`)
  assert.ok(apiDrives().some(d => d.id === '@dropbox' && d.bin) && apiDrives().some(d => d.id === '@dav' && !d.bin))
})

test('the Files route: a signed-in drive under @, uploads, and the bin rules', async () => {
  W.clear(); W.set('', { dir: true })
  store({ dav: { provider: 'webdav', label: 'NAS', url: `${base}/dav/`, user: 'me', password: PASSWORD } })
  const route = createFiles({ run: async () => ({ ok: false, stdout: '', stderr: 'no' }), sshHost: '', here: process.cwd() })
  const go = async (method, url, body) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
    req.method = method
    req.headers = {}
    let out = null
    const send = (_r, code, v) => { out = { code, body: v } }
    const readBody = async () => (body ? JSON.parse(body) : {})
    try { await route(new URL(url, 'http://hub.invalid'), req, {}, { send, readBody }) } catch (e) { out = { code: e.code, body: { error: e.message } } }
    return out
  }
  assert.equal((await go('POST', '/api/files/drives/upload?path=%40dav&name=a.txt', 'hi')).body.path, '@dav/a.txt')
  assert.equal((await go('POST', '/api/files/drives/upload?path=%40dav&name=a.txt&rename=1', 'hi')).body.path, '@dav/a (2).txt')
  assert.deepEqual((await go('GET', '/api/files/drives?path=%40dav')).body.entries.map(e => e.name), ['a (2).txt', 'a.txt'])
  assert.match((await go('POST', '/api/files/drives/upload?path=%40dav&name=secrets.json', '{}')).body.error, /holds keys/)
  assert.match((await go('POST', '/api/files/drives/delete', JSON.stringify({ paths: ['@dav/a.txt'] }))).body.error, /no bin/)
  assert.equal((await go('GET', '/api/files/drives?path=%40gone')).code, 404)
  const view = await go('GET', '/api/clouddrives')
  assert.equal(view.body.connected[0].drive, '@dav')
  assert.ok(!JSON.stringify(view.body).includes(PASSWORD))

  // A local folder: streamed to disk, never over a file that's there.
  const dir = tempDir(), rel = encodeURIComponent(path.relative(os.homedir(), dir).split(path.sep).join('/'))
  assert.equal((await go('POST', `/api/files/laptop/upload?path=${rel}&name=photo.jpg`, 'JPEGDATA')).code, 200)
  assert.equal(fs.readFileSync(path.join(dir, 'photo.jpg'), 'utf8'), 'JPEGDATA')
  assert.equal((await go('POST', `/api/files/laptop/upload?path=${rel}&name=photo.jpg`, 'OTHER')).code, 409)
  assert.equal(fs.readFileSync(path.join(dir, 'photo.jpg'), 'utf8'), 'JPEGDATA', 'the first one is untouched')
  await go('POST', `/api/files/laptop/upload?path=${rel}&name=photo.jpg&rename=1`, 'OTHER')
  assert.equal(fs.readFileSync(path.join(dir, 'photo (2).jpg'), 'utf8'), 'OTHER')
  assert.match((await go('POST', `/api/files/laptop/upload?path=${rel}&name=..%2Fx`, 'X')).body.error, /isn’t allowed/)
})
