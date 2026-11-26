// House: a 3D scan of the home, its rooms, and pins that tie a place in it to something LocalHub can see and control.
//
//   GET    /api/house                     -> { scan: { name, size, at } | null, plan: { rooms, pins, names, erase, tidy } }
//   PUT    /api/house/scan                <a .glb, .usdz or .fbx file> (x-name: its file name) keeps it as the house's scan
//   DELETE /api/house/scan                forgets the scan (the rooms and pins stay)
//   GET    /api/house/scan.<glb|usdz|fbx> the scan, in the format it came in
//   POST   /api/house/plan                { rooms, pins, names, erase, tidy } the whole plan, checked and kept
//   GET    /api/house/devices             -> { devices: [{ ip, mac, name, kind, paired?, here? }] } what is on the home network
//   GET    /api/house/live                -> { pins: { <id>: { on?, text, level? } } } what each pin's thing is doing now
//   POST   /api/house/act                 { pin, action, value? } turns it on or off, plays or pauses, sets a temperature
//   GET    /vendor/three/<file>.js        three.js, for the House tab's viewer (vendor/three)
//
// The scan never leaves this computer: it lives in data/house/. A pin's thing is one of:
//   tv          the TV running LocalHub (on / off)          pc       this computer (its music: play / pause)
//   ha          a Home Assistant entity (light, switch, climate, sensor), through Connections, so the token stays there
//   device      something on the home network, by its hardware address (shown online or not; named here)
//   note        just a label
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import dns from 'node:dns/promises'
import os from 'node:os'
import { PORT } from './config.mjs'

const MAX_SCAN = 400 * 2 ** 20 // a whole house from a phone is usually 20-150 MB
const KINDS = new Set(['tv', 'pc', 'ha', 'device', 'note'])
const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/
const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/
const VENDOR = new Set(['three.module.js', 'three.core.js', 'GLTFLoader.js', 'OrbitControls.js', 'BufferGeometryUtils.js', 'SkeletonUtils.js',
  'USDLoader.js', 'USDAParser.js', 'USDCParser.js', 'USDComposer.js', 'FBXLoader.js', 'NURBSCurve.js', 'NURBSUtils.js', 'fflate.module.js'])
// What a scan file is, from its first bytes: glTF binary, a USDZ (a zip), or FBX (binary or text).
export function formatOf(head) {
  const b = Buffer.from(head)
  if (b.subarray(0, 4).toString('latin1') === 'glTF') return 'glb'
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return 'usdz'
  if (b.subarray(0, 18).toString('latin1') === 'Kaydara FBX Binary') return 'fbx'
  if (/FBXHeaderExtension|; FBX \d/.test(b.toString('latin1'))) return 'fbx'
  return ''
}
const TYPES = { glb: 'model/gltf-binary', usdz: 'model/vnd.usdz+zip', fbx: 'application/octet-stream' }

const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n)
const num = v => (Number.isFinite(+v) ? Math.round(+v * 1000) / 1000 : 0)
const vec = v => (Array.isArray(v) && v.length === 3 ? v.map(num) : null)

/** A plan as sent by the page: only what it may hold, every string short, every number finite. */
export function cleanPlan(p) {
  const rooms = (Array.isArray(p?.rooms) ? p.rooms : []).slice(0, 100).map(r => ({ id: str(r.id, 40), name: str(r.name, 40), pos: vec(r.pos) }))
    .filter(r => ID_RE.test(r.id) && r.name && r.pos)
  const pins = (Array.isArray(p?.pins) ? p.pins : []).slice(0, 300).map(x => {
    const kind = KINDS.has(x.kind) ? x.kind : 'note'
    const target = kind === 'ha' ? str(x.target, 120).replace(/[^\w.]/g, '') : kind === 'device' ? str(x.target, 17).toLowerCase() : ''
    return { id: str(x.id, 40), label: str(x.label, 60), kind, target, room: str(x.room, 40), pos: vec(x.pos) }
  }).filter(x => ID_RE.test(x.id) && x.pos && (x.kind !== 'device' || MAC_RE.test(x.target)) && (x.kind !== 'ha' || /^[a-z_]+\.[\w]+$/.test(x.target)))
  const names = {}
  for (const [mac, name] of Object.entries(p?.names && typeof p.names === 'object' ? p.names : {}).slice(0, 300)) if (MAC_RE.test(mac) && str(name, 40)) names[mac] = str(name, 40)
  // What the Eraser hid: spots and a radius, applied when the scan is shown (the file itself is never changed).
  const erase = (Array.isArray(p?.erase) ? p.erase : []).slice(-500).map(e => ({ pos: vec(e?.pos), r: Math.min(2, Math.max(0.05, num(e?.r) || 0.4)) })).filter(e => e.pos)
  // Loose bits floating apart from the house (someone walking past) are hidden unless this is turned off.
  const tidy = p?.tidy !== false
  // Quarter turns about the left-right axis, for a scan that came in lying on its side.
  const turn = [0, 1, 2, 3].includes(p?.turn) ? p.turn : 0
  return { rooms, pins, names, erase, tidy, turn }
}

/** Windows' and Linux's neighbour tables -> [{ ip, mac }] for the home network's own addresses. */
export function parseNeighbours(text) {
  const out = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    const m = /\b(\d{1,3}(?:\.\d{1,3}){3})\b.*?\b([0-9a-f]{2}[-:](?:[0-9a-f]{2}[-:]){4}[0-9a-f]{2})\b/i.exec(line)
    if (!m) continue
    const ip = m[1], mac = m[2].toLowerCase().replace(/-/g, ':')
    if (mac === 'ff:ff:ff:ff:ff:ff' || mac.startsWith('01:00:5e') || /^(224|239|255)\./.test(ip) || ip.endsWith('.255')) continue
    if (!/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip)) continue
    out.set(ip, { ip, mac })
  }
  return [...out.values()]
}

export function create({ here }) {
  const DIR = path.join(here, 'data', 'house')
  const META = path.join(DIR, 'scan.json'), PLAN = path.join(DIR, 'plan.json')
  const fileOf = f => path.join(DIR, `scan.${f}`)
  const current = () => ['glb', 'usdz', 'fbx'].find(f => fs.existsSync(fileOf(f))) || ''
  fs.mkdirSync(DIR, { recursive: true })
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }
  const write = (f, v) => { const t = `${f}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f) }
  const plan = () => cleanPlan(read(PLAN, {}))
  const scan = () => { const f = current(); if (!f) return null; const st = fs.statSync(fileOf(f)); return { name: `scan.${f}`, size: st.size, at: st.mtimeMs, ...read(META, {}), format: f } }
  const hub = async (p, init = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { ...init, headers: { 'x-hub': '1', 'content-type': 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(10e3) })
    let body = null
    try { body = await r.json() } catch {}
    return { status: r.status, body }
  }

  // ---------- devices on the home network ----------
  const names = new Map() // ip -> name from the network's own DNS
  let devicesAt = 0, devicesCache = []
  const neighbours = () => new Promise(resolve => {
    const [cmd, args] = process.platform === 'win32' ? ['arp', ['-a']] : ['ip', ['neigh']]
    execFile(cmd, args, { windowsHide: true, timeout: 8000 }, (e, out) => resolve(e ? [] : parseNeighbours(out)))
  })
  const mine = () => Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address)
  async function devices() {
    if (Date.now() - devicesAt < 15_000) return devicesCache
    const [list, paired] = await Promise.all([neighbours(), hub('/api/pair/devices').then(r => r.body?.devices || []).catch(() => [])])
    await Promise.all(list.filter(d => !names.has(d.ip)).slice(0, 40).map(d => Promise.race([dns.reverse(d.ip), new Promise(r => setTimeout(() => r([]), 1500))]).then(h => names.set(d.ip, (h[0] || '').replace(/\.(local|lan|home|localdomain)$/i, '')), () => names.set(d.ip, ''))))
    const given = plan().names, me = mine()
    const gateway = me.map(ip => ip.replace(/\.\d+$/, '.1'))
    devicesCache = [
      ...me.filter(ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)).map(ip => ({ ip, mac: '', name: 'This computer', kind: 'pc', here: true })),
      ...list.filter(d => !me.includes(d.ip)).map(d => ({ ip: d.ip, mac: d.mac, name: given[d.mac] || names.get(d.ip) || (gateway.includes(d.ip) ? 'Router' : ''), kind: gateway.includes(d.ip) ? 'router' : /^.[26ae]/.test(d.mac) ? 'private' : 'device' })),
    ]
    devicesCache.paired = paired.map(p => ({ name: p.name, platform: p.platform, lastSeen: p.lastSeen }))
    devicesAt = Date.now()
    return devicesCache
  }

  // ---------- what each pin's thing is doing ----------
  async function live() {
    const p = plan(), out = {}
    const need = k => p.pins.some(x => x.kind === k)
    const [tvp, mus, devs] = await Promise.all([
      need('tv') ? hub('/api/tv/status').then(r => r.body).catch(() => null) : null, // the hub's own view: instant, unlike asking the TV
      need('pc') ? hub('/api/music').then(r => r.body).catch(() => null) : null,
      need('device') ? devices().catch(() => []) : [],
    ])
    for (const x of p.pins) {
      if (x.kind === 'tv') out[x.id] = !tvp?.tv?.setUp ? { text: 'No TV set up' } : tvp.tv.on ? { on: true, text: 'On, showing LocalHub' } : { on: false, text: 'Off, or not on LocalHub' }
      else if (x.kind === 'pc') { const n = mus?.now; out[x.id] = { on: !!n?.playing, text: n?.title ? `${n.playing ? 'Playing' : 'Paused'}: ${n.title}${n.artist ? ` · ${n.artist}` : ''}` : 'On · nothing playing' } }
      else if (x.kind === 'device') { const d = devs.find(d => d.mac === x.target); out[x.id] = { on: !!d, text: d ? `Online · ${d.ip}` : 'Not seen on the network' } }
      else if (x.kind === 'ha') {
        const r = await hub('/api/connections/call', { method: 'POST', body: JSON.stringify({ connection: 'homeassistant', action: 'get_state', params: { entity_id: x.target } }) }).catch(() => null)
        let s = null
        try { s = typeof r?.body?.data === 'string' ? JSON.parse(r.body.data) : r?.body?.data } catch {}
        if (!r || r.status >= 400 || !s?.state) { out[x.id] = { text: r?.status === 404 || /not connected/i.test(r?.body?.error || '') ? 'Connect Home Assistant in Settings › Services' : 'Not reachable' }; continue }
        const a = s.attributes || {}, unit = a.unit_of_measurement || ''
        out[x.id] = x.target.startsWith('climate.')
          ? { on: s.state !== 'off', level: a.temperature ?? null, text: `${s.state}${a.current_temperature != null ? ` · ${a.current_temperature}°` : ''}${a.temperature != null ? ` → ${a.temperature}°` : ''}` }
          : { on: s.state === 'on', text: `${s.state}${unit ? ` ${unit}` : ''}` }
      } else out[x.id] = { text: '' }
    }
    return { pins: out }
  }

  // ---------- doing something ----------
  async function act({ pin, action, value }) {
    const x = plan().pins.find(p => p.id === pin)
    if (!x) return { status: 404, body: { error: 'There’s no pin with that id.' } }
    if (x.kind === 'tv') {
      if (!['on', 'off', 'toggle'].includes(action)) return { status: 400, body: { error: 'A TV can be turned on, off or toggled.' } }
      let on = action === 'on'
      if (action === 'toggle') on = !(await hub('/api/tv/status').then(r => r.body?.tv?.on).catch(() => false))
      return hub('/api/tv/power', { method: 'POST', body: JSON.stringify({ on }) })
    }
    if (x.kind === 'pc') {
      if (!['toggle', 'next', 'prev'].includes(action)) return { status: 400, body: { error: 'This computer’s music can be played, paused, skipped or gone back.' } }
      return hub('/api/music/do', { method: 'POST', body: JSON.stringify({ action }) })
    }
    if (x.kind === 'ha') {
      const domain = x.target.split('.')[0]
      let service, data = { entity_id: x.target }
      if (action === 'set' && domain === 'climate' && Number.isFinite(+value) && +value >= 40 && +value <= 95) { service = 'set_temperature'; data.temperature = +value }
      else if (['on', 'off', 'toggle'].includes(action) && ['light', 'switch', 'fan', 'climate', 'media_player', 'input_boolean', 'cover', 'lock'].includes(domain)) service = { on: 'turn_on', off: 'turn_off', toggle: 'toggle' }[action]
      else return { status: 400, body: { error: 'That can’t be done to this one.' } }
      return hub('/api/connections/call', { method: 'POST', body: JSON.stringify({ connection: 'homeassistant', action: 'call_service', params: { domain, service, ...data } }) })
    }
    return { status: 400, body: { error: 'This pin has nothing to control.' } }
  }

  // ---------- the scan, streamed to disk ----------
  function saveScan(req, res, send) {
    const len = Number(req.headers['content-length'] || 0)
    if (len > MAX_SCAN) return send(res, 413, { error: `That scan is ${Math.round(len / 2 ** 20)} MB; the most is ${MAX_SCAN / 2 ** 20} MB. Export a lighter one (fewer triangles or smaller textures).` })
    const tmp = path.join(DIR, 'scan.part'), out = fs.createWriteStream(tmp)
    let size = 0, head = Buffer.alloc(0), failed = ''
    req.on('data', c => {
      if (failed) return
      size += c.length
      if (head.length < 400) head = Buffer.concat([head, c]).subarray(0, 400)
      if (size > MAX_SCAN) { failed = 'too big'; req.destroy(); out.destroy() }
    })
    req.pipe(out)
    out.on('finish', () => {
      if (failed) return
      const format = formatOf(head)
      if (!format) { fs.rmSync(tmp, { force: true }); return send(res, 400, { error: 'That isn’t a scan LocalHub can show. Export it as GLB, USDZ or FBX and add it again.' }) }
      for (const f of ['glb', 'usdz', 'fbx']) fs.rmSync(fileOf(f), { force: true })
      fs.renameSync(tmp, fileOf(format))
      const meta = { name: str(decodeURIComponent(req.headers['x-name'] || `scan.${format}`), 120), size, at: Date.now(), format }
      write(META, meta)
      send(res, 200, { ok: true, scan: meta })
    })
    out.on('error', e => { fs.rmSync(tmp, { force: true }); if (!res.headersSent) send(res, 500, { error: e.message }) })
    req.on('error', () => fs.rmSync(tmp, { force: true }))
  }

  return async function route(url, req, res, { send, readBody }) {
    const p = url.pathname
    const v = /^\/vendor\/three\/([\w.]+\.js)$/.exec(p)
    if (v && VENDOR.has(v[1]) && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=604800' })
      return void res.end(fs.readFileSync(path.join(here, 'vendor', 'three', v[1]))) || true
    }
    if (!p.startsWith('/api/house')) return false
    if (p === '/api/house' && req.method === 'GET') return send(res, 200, { scan: scan(), plan: plan() }), true
    if (p === '/api/house/scan' && req.method === 'PUT') return saveScan(req, res, send), true
    if (p === '/api/house/scan' && req.method === 'DELETE') { for (const f of ['glb', 'usdz', 'fbx']) fs.rmSync(fileOf(f), { force: true }); fs.rmSync(META, { force: true }); return send(res, 200, { ok: true }), true }
    const sf = /^\/api\/house\/scan\.(glb|usdz|fbx)$/.exec(p)
    if (sf && req.method === 'GET') {
      if (current() !== sf[1]) return send(res, 404, { error: 'No scan in that format.' }), true
      res.writeHead(200, { 'content-type': TYPES[sf[1]], 'content-length': fs.statSync(fileOf(sf[1])).size, 'cache-control': 'no-cache' })
      fs.createReadStream(fileOf(sf[1])).pipe(res)
      return true
    }
    if (p === '/api/house/plan' && req.method === 'POST') { const clean = cleanPlan(await readBody(req)); write(PLAN, clean); return send(res, 200, { ok: true, plan: clean }), true }
    if (p === '/api/house/devices' && req.method === 'GET') { const d = await devices(); return send(res, 200, { devices: d, paired: d.paired || [] }), true }
    if (p === '/api/house/live' && req.method === 'GET') return send(res, 200, await live()), true
    if (p === '/api/house/act' && req.method === 'POST') { const r = await act(await readBody(req)); return send(res, r.status >= 400 ? r.status : 200, r.body || {}), true }
    return send(res, 404, { error: 'not found' }), true
  }
}
