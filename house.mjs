// House: a 3D scan of the home, its rooms, and pins that tie a place in it to something LocalHub can see and control.
//
//   GET    /api/house                     -> { scans: [{ id, name, size, at, format, x, y, z, spin }], plan }
//   PUT    /api/house/scan                <a .glb, .usdz or .fbx file> (x-name: its file name) adds a scan of part of the home
//   POST   /api/house/scan/<id>           { name?, x?, y?, z?, spin? } moves a scan to line it up with the others (m, degrees)
//   DELETE /api/house/scan/<id>           forgets that scan (the rooms and pins stay)
//   GET    /api/house/scan/<id>.<fmt>     a scan, in the format it came in
//   POST   /api/house/plan                { rooms, pins, names, erase, tidy, turn, model } the whole plan, checked and kept
//   POST   /api/house/model               { rooms?, objects?, walls?, ... } changes to the model (the Assistant's way in)
//   GET    /api/house/model.js            the page's model reader and drawer (house-model.js)
//   POST   /api/house/identify            { rooms: [{ id, image }], objects: [{ id, image, size }] } pictures (JPEG data URLs)
//                                         -> { rooms: [{ id, type, name, floor, things }], objects: [{ id, kind, label }] }
//                                         what the Assistant's model sees in them (through Codex on the user's ChatGPT)
//   GET    /api/house/devices             -> { devices: [{ ip, mac, name, kind, paired?, here? }] } what is on the home network
//   GET    /api/house/live                -> { pins: { <id>: { on?, text, level? } } } what each pin's thing is doing now
//   POST   /api/house/act                 { pin, action, value? } turns it on or off, plays or pauses, sets a temperature
//   GET    /vendor/three/<file>.js        three.js, for the House tab's viewer (vendor/three)
//
// The scan never leaves this computer: it lives in data/house/. A pin's thing is one of:
//   tv          the TV running LocalHub (on / off)          pc       this computer (its music: play / pause)
//   ha          a Home Assistant entity (light, switch, climate, sensor), through Connections, so the token stays there
//   device      a device from the Devices tab (devices.mjs), by its key there (self, lan:<mac>, ts:<id>…), or, from before,
//               by its hardware address on the home network; shown online or not
//   smart       anything in the Smart home list (smarthome.mjs), by its id there, like kasa:kasa-1a2b3c; it asks the same way
//   note        just a label
import fs from 'node:fs'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import dns from 'node:dns/promises'
import os from 'node:os'
import { PORT } from './config.mjs'

const MAX_SCAN = 400 * 2 ** 20 // a whole house from a phone is usually 20-150 MB
const KINDS = new Set(['tv', 'pc', 'ha', 'device', 'smart', 'note'])
const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/
const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/
const DEVICE_KEY = /^(self|[a-z]{2,8}:[\w:.-]{1,80})$/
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
// What the Assistant's model is asked to answer, exactly: every field there, nothing more.
const ROOM_TYPES = ['living room', 'kitchen', 'dining room', 'bedroom', 'bathroom', 'office', 'hall', 'laundry', 'garage', 'stairs', 'closet', 'outside', 'other']
const identifySchema = () => ({
  type: 'object', additionalProperties: false, required: ['rooms', 'objects'],
  properties: {
    rooms: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'type', 'name', 'floor', 'split', 'things'], properties: {
      id: { type: 'string' }, type: { type: 'string', enum: ROOM_TYPES }, name: { type: 'string' }, floor: { type: 'string', enum: ['wood', 'tile', 'stone', 'carpet', 'concrete'] },
      split: { type: 'object', additionalProperties: false, required: ['line', 'at', 'first', 'second'], properties: { line: { type: 'string', enum: ['none', 'down', 'across'] }, at: { type: 'number' }, first: { type: 'string' }, second: { type: 'string' } } },
      things: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['kind', 'label', 'x', 'y', 'w', 'h'], properties: {
        kind: { type: 'string', enum: [...MKINDS_LIST] }, label: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } } } },
    } } },
    objects: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'kind', 'label'], properties: {
      id: { type: 'string' }, kind: { type: 'string', enum: [...MKINDS_LIST, 'none'] }, label: { type: 'string' } } } },
  },
})
const TYPES = { glb: 'model/gltf-binary', usdz: 'model/vnd.usdz+zip', fbx: 'application/octet-stream' }

const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n)
const num = v => (Number.isFinite(+v) ? Math.round(+v * 1000) / 1000 : 0)
const vec = v => (Array.isArray(v) && v.length === 3 ? v.map(num) : null)

// The model of the home (house-model.js): walls, rooms and furniture, in its own frame. Only sane sizes and numbers.
const MKINDS_LIST = ['sofa', 'sectional', 'armchair', 'bed', 'table', 'coffeetable', 'desk', 'chair', 'stool', 'counter', 'stove', 'sink', 'fridge', 'cabinet', 'dresser', 'nightstand', 'shelf', 'tv', 'monitor', 'speaker', 'toilet', 'bath', 'shower', 'basin', 'washer', 'dryer', 'plant', 'lamp', 'rug', 'stairs', 'box']
const MKINDS = new Set(MKINDS_LIST)
const MFLOORS = new Set(['wood', 'tile', 'stone', 'carpet', 'concrete'])
const pt = v => (Array.isArray(v) && v.length === 2 && v.every(n => Number.isFinite(+n) && Math.abs(+n) < 1000) ? v.map(n => Math.round(+n * 100) / 100) : null)
const MID = /^[a-z][a-z0-9-]{0,20}$/
// How the model is drawn: wall and wall-top colours (#rrggbb), and light or dark (or following the hub's own look).
const HEX = /^#[0-9a-f]{6}$/i
export function cleanStyle(st) {
  return { walls: HEX.test(st?.walls) ? st.walls.toLowerCase() : '#f6f4f0', caps: HEX.test(st?.caps) ? st.caps.toLowerCase() : '#6f6a65', theme: ['light', 'dark'].includes(st?.theme) ? st.theme : 'auto' }
}
export function cleanModel(m) {
  if (!m || typeof m !== 'object') return null
  // A model from before storeys had one grid and one floor: it is the one storey.
  const grids0 = Array.isArray(m.grids) ? m.grids : m.grid ? [m.grid] : []
  const levels0 = Array.isArray(m.levels) && m.levels.length ? m.levels : [{ floor: m.floor, name: 'Home' }]
  const n = Math.min(6, Math.max(1, levels0.length))
  const levels = levels0.slice(0, n).map(l => ({ floor: num(l?.floor), name: str(l?.name, 30) }))
  const grids = levels.map((_, i) => {
    const g = grids0[i] || {}
    const w = Math.floor(+g.w), h = Math.floor(+g.h)
    let rle = Array.isArray(g.rle) && w > 0 && h > 0 && w * h <= 1e6 ? g.rle.slice(0, 200000).map(x => Math.max(0, Math.floor(+x) || 0)) : []
    if (rle.reduce((a, x, j) => a + (j % 2 ? x : 0), 0) !== w * h) rle = []
    return rle.length ? { x0: num(g.x0), z0: num(g.z0), cell: Math.min(1, Math.max(0.02, num(g.cell) || 0.1)), w, h, rle } : { x0: 0, z0: 0, cell: 0.1, w: 0, h: 0, rle: [] }
  })
  const lvl = x => (Number.isInteger(x) && x >= 0 && x < n ? x : 0)
  const walls = (Array.isArray(m.walls) ? m.walls : []).slice(0, 900).map(x => ({ id: str(x?.id, 20), level: lvl(x?.level), a: pt(x?.a), b: pt(x?.b) })).filter(x => MID.test(x.id) && x.a && x.b)
  const rooms = (Array.isArray(m.rooms) ? m.rooms : []).slice(0, 60).map(r => ({ id: str(r?.id, 20), level: lvl(r?.level), name: str(r?.name, 40), ...(r?.auto === true && str(r?.name, 40) ? { auto: true } : {}), floor: MFLOORS.has(r?.floor) ? r.floor : 'wood', ...(HEX.test(r?.walls) ? { walls: r.walls.toLowerCase() } : {}), at: pt(r?.at), area: Math.max(0, num(r?.area)) })).filter(r => MID.test(r.id) && r.at)
  const objects = (Array.isArray(m.objects) ? m.objects : []).slice(0, 300).map(o => ({
    id: str(o?.id, 20), level: lvl(o?.level), kind: MKINDS.has(o?.kind) ? o.kind : 'box', at: pt(o?.at),
    size: Array.isArray(o?.size) && o.size.length === 3 ? o.size.map(x => Math.min(8, Math.max(0.03, num(x)))) : null,
    turn: [0, 1, 2, 3].includes(o?.turn) ? o.turn : 0, ...(str(o?.label, 40) ? { label: str(o.label, 40) } : {}),
  })).filter(o => MID.test(o.id) && o.at && o.size)
  const main = lvl(m.main)
  return {
    v: 2, angle: num(m.angle), floor: levels[main].floor, main, height: Math.min(4, Math.max(2, num(m.height) || 2.4)),
    levels, grids, walls, rooms, objects, style: cleanStyle(m.style), at: Number.isFinite(+m.at) ? +m.at : Date.now(),
  }
}

/** A plan as sent by the page: only what it may hold, every string short, every number finite. */
export function cleanPlan(p) {
  const rooms = (Array.isArray(p?.rooms) ? p.rooms : []).slice(0, 100).map(r => ({ id: str(r.id, 40), name: str(r.name, 40), pos: vec(r.pos) }))
    .filter(r => ID_RE.test(r.id) && r.name && r.pos)
  const pins = (Array.isArray(p?.pins) ? p.pins : []).slice(0, 300).map(x => {
    const kind = KINDS.has(x.kind) ? x.kind : 'note'
    const target = kind === 'ha' ? str(x.target, 120).replace(/[^\w.]/g, '') : kind === 'smart' ? str(x.target, 140).replace(/[^\w.:-]/g, '') : kind === 'device' ? (t => (MAC_RE.test(t.toLowerCase()) ? t.toLowerCase() : t))(str(x.target, 90)) : ''
    // obj: the piece of furniture in the model this pin belongs to (a pin made by linking it); it moves with it.
    return { id: str(x.id, 40), label: str(x.label, 60), kind, target, room: str(x.room, 40), pos: vec(x.pos), ...(MID.test(x.obj) ? { obj: x.obj } : {}) }
  }).filter(x => ID_RE.test(x.id) && x.pos && (x.kind !== 'device' || MAC_RE.test(x.target.toLowerCase()) || DEVICE_KEY.test(x.target)) && (x.kind !== 'ha' || /^[a-z_]+\.[\w]+$/.test(x.target)) && (x.kind !== 'smart' || /^(ha|kasa|shelly|wol):[\w.-]+$/.test(x.target)))
  const names = {}
  for (const [mac, name] of Object.entries(p?.names && typeof p.names === 'object' ? p.names : {}).slice(0, 300)) if (MAC_RE.test(mac) && str(name, 40)) names[mac] = str(name, 40)
  // What the Eraser hid: spots and a radius, applied when the scan is shown (the file itself is never changed).
  const erase = (Array.isArray(p?.erase) ? p.erase : []).slice(-500).map(e => ({ pos: vec(e?.pos), r: Math.min(2, Math.max(0.05, num(e?.r) || 0.4)) })).filter(e => e.pos)
  // Loose bits floating apart from the house (someone walking past) are hidden unless this is turned off.
  const tidy = p?.tidy !== false
  // Quarter turns about the left-right axis, for a scan that came in lying on its side.
  const turn = [0, 1, 2, 3].includes(p?.turn) ? p.turn : 0
  const model = p?.model ? cleanModel(p.model) : null
  // What the family says about the home ("three floors: basement, main and 2nd"; "the room with the cars is the garage"),
  // read by Identify with AI every time, so a correction is never lost when the model is made again.
  const notes = String(p?.notes ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').slice(0, 2000)
  return { rooms, pins, names, erase, tidy, turn, ...(notes.trim() ? { notes } : {}), ...(model ? { model } : {}) }
}

// Where things in the model are in the world (pins live in the world): the model's frame turned by its angle.
const topOf = (m, o) => { const c = Math.cos(m.angle), s = Math.sin(m.angle); return [o.at[0] * c - o.at[1] * s, (m.levels?.[o.level ?? 0]?.floor ?? m.floor) + (o.size?.[2] || 0.5) + 0.15, o.at[0] * s + o.at[1] * c].map(n => Math.round(n * 1000) / 1000) }
function roomAt(m, at, level = 0) {
  const g = m.grids?.[level]
  if (!g?.w) return ''
  const x = Math.floor((at[0] - g.x0) / g.cell), y = Math.floor((at[1] - g.z0) / g.cell)
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return ''
  let k = 0, i = y * g.w + x
  for (let j = 0; j + 1 < g.rle.length; j += 2) { if (i < k + g.rle[j + 1]) return m.rooms[g.rle[j] - 1]?.id || ''; k += g.rle[j + 1] }
  return ''
}

// A scan's place among the others: moved along the floor (x, z), up or down a storey (y), turned (spin, degrees).
const placeOf = s => ({ x: num(s?.x), y: num(s?.y), z: num(s?.z), spin: ((num(s?.spin) % 360) + 360) % 360 })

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
  const PLAN = path.join(DIR, 'plan.json'), SCANS = path.join(DIR, 'scans'), LIST = path.join(DIR, 'scans.json')
  fs.mkdirSync(SCANS, { recursive: true })
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }
  const write = (f, v) => { const t = `${f}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f) }
  const plan = () => cleanPlan(read(PLAN, {}))
  const fileOf = s => path.join(SCANS, `${s.id}.${s.format}`)
  const scans = () => (Array.isArray(read(LIST, [])) ? read(LIST, []) : []).filter(s => ID_RE.test(s?.id) && TYPES[s.format] && fs.existsSync(fileOf(s))).map(s => ({ id: s.id, name: str(s.name, 120), size: s.size, at: s.at, format: s.format, ...placeOf(s) }))
  // The one scan kept before there could be several becomes the first of the list.
  for (const f of ['glb', 'usdz', 'fbx']) {
    const old = path.join(DIR, `scan.${f}`)
    if (!fs.existsSync(old)) continue
    const meta = read(path.join(DIR, 'scan.json'), {}), s = { id: 'scan-1', name: str(meta.name || `scan.${f}`, 120), size: fs.statSync(old).size, at: meta.at || Date.now(), format: f, ...placeOf({}) }
    fs.renameSync(old, fileOf(s))
    write(LIST, [...scans().filter(x => x.id !== s.id), s])
    fs.rmSync(path.join(DIR, 'scan.json'), { force: true })
  }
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
    const [tvp, mus, devs, every, smart] = await Promise.all([
      need('tv') ? hub('/api/tv/status').then(r => r.body).catch(() => null) : null, // the hub's own view: instant, unlike asking the TV
      need('pc') ? hub('/api/music').then(r => r.body).catch(() => null) : null,
      need('device') ? devices().catch(() => []) : [],
      need('device') ? hub('/api/devices').then(r => r.body?.devices || []).catch(() => []) : [],
      need('smart') ? hub('/api/smart').then(r => r.body?.things || []).catch(() => []) : [],
    ])
    for (const x of p.pins) {
      if (x.kind === 'tv') out[x.id] = !tvp?.tv?.setUp ? { text: 'No TV set up' } : tvp.tv.on ? { on: true, text: 'On, showing LocalHub' } : { on: false, text: 'Off, or not on LocalHub' }
      else if (x.kind === 'pc') { const n = mus?.now; out[x.id] = { on: !!n?.playing, text: n?.title ? `${n.playing ? 'Playing' : 'Paused'}: ${n.title}${n.artist ? ` · ${n.artist}` : ''}` : 'On · nothing playing' } }
      else if (x.kind === 'device') {
        // The Devices tab's own list first (every network the device is on), then the home network's table.
        const e = every.find(d => d.key === x.target || d.keys?.includes(x.target) || d.keys?.includes(`lan:${x.target.toLowerCase()}`))
        if (e) { const v = e.via?.find(v => v.online) || e.via?.[0]; out[x.id] = { on: !!e.online, text: e.online ? `Online${v?.network ? ` · ${v.network}` : ''}${v?.address ? ` · ${v.address}` : ''}` : 'Offline' }; continue }
        const d = devs.find(d => d.mac === x.target.toLowerCase()); out[x.id] = { on: !!d, text: d ? `Online · ${d.ip}` : 'Not seen on the network' }
      }
      else if (x.kind === 'smart') { const t = smart.find(t => t.id === x.target); out[x.id] = t ? { on: !!t.on, text: t.text } : { text: 'Not in the Smart home list' } }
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
    if (x.kind === 'smart') return hub('/api/smart/act', { method: 'POST', body: JSON.stringify({ id: x.target, action, value }) })
    return { status: 400, body: { error: 'This pin has nothing to control.' } }
  }

  // ---------- what is in the pictures: the Assistant's model, through Codex ----------
  async function identify({ plans = [], rooms = [], objects = [] } = {}) {
    const notes = plan().notes || ''
    const { findCodex } = await import('./chat.mjs')
    const { hubConfig } = await import('./config.mjs')
    const codex = findCodex()
    if (!codex) return { status: 409, body: { error: 'The Assistant isn’t set up with ChatGPT (Codex) on this computer, so pictures can’t be looked at.' } }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'house-id-'))
    try {
      const files = [], lines = []
      const keep = (kind, id, url) => {
        const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(String(url || ''))
        if (!m || !/^[a-z][a-z0-9-]{0,20}$/.test(String(id))) return false
        const f = path.join(dir, `${kind}-${id}.${m[1] === 'png' ? 'png' : 'jpg'}`)
        fs.writeFileSync(f, Buffer.from(m[2], 'base64'))
        files.push(f)
        return true
      }
      for (const p of plans.slice(0, 6)) if (keep('plan', `l${Number(p.level) || 0}`, p.image)) lines.push(`Picture ${files.length}: the whole ${str(p.name, 30) || 'floor'}, straight down from above with the ceiling cut away; every room is outlined in yellow and labelled with its id. Use it to see how the rooms fit together and which is which: rooms with cars in them are the garage, ground outside the house is the driveway, patio or yard.`)
      for (const r of rooms.slice(0, 30)) if (keep('room', r.id, r.image)) lines.push(`Picture ${files.length}: room ${r.id}, seen straight down from above with the ceiling cut away. It is ${Number(r.w) || '?'} m wide (left to right) and ${Number(r.d) || '?'} m deep (top to bottom).`)
      for (const o of objects.slice(0, 60)) if (keep('thing', o.id, o.image)) lines.push(`Picture ${files.length}: thing ${o.id}, seen from above at an angle; the piece in the middle measures about ${(o.size || []).map(n => Number(n).toFixed(1)).join(' × ')} m (width × depth × height).`)
      if (!files.length) return { status: 400, body: { error: 'No pictures came with that.' } }
      const schema = path.join(dir, 'schema.json'), outFile = path.join(dir, 'out.json')
      fs.writeFileSync(schema, JSON.stringify(identifySchema()))
      const prompt = [
        'These are pictures of a home from a phone LiDAR scan (textured, a little rough). Say what is in them.',
        ...lines,
        '',
        'For each room picture: its type, a name of one to three words the family would use, with no description (like "Living room", "Kitchen", "Garage", "Bedroom", "Bathroom", "Hall", "Office"; never "Bedroom with two beds" or "Wood floor hallway"; if two rooms would get the same name, number them: "Bedroom 2"), the floor (wood, tile, stone, carpet or concrete), and the furniture and appliances you can see as things, each with its kind, a short label, and its box in the picture as x, y (centre) and w, h, all from 0 to 1 of the picture\'s width and height. Include TVs (on a wall or a stand), beds, sofas, tables, toilets, baths, showers, kitchen counters, stoves, fridges, washers.',
        'For each thing picture: what the piece in the middle is (kind), with a short label, or kind "none" if it is clutter, a wall, a person or not furniture.',
        'If one room picture is really two rooms with no wall between them (a kitchen and a living room in one open space), give split: line "down" (a line from top to bottom) or "across" (left to right), at (0 to 1 of the picture\'s width for down, height for across), first (the name of the part left of or above the line), second (the other part). Otherwise line "none".',
        'Answer for every picture, with the ids given.',
        ...(notes.trim() ? ['', 'What the family says about this home (always true, it overrides what the pictures seem to show):', notes.trim()] : []),
      ].join('\n')
      const model = hubConfig().assistant.defaultModel || 'gpt-6-luna'
      const args = [...codex[1], 'exec', '--ignore-user-config', '--disable', 'apps', '--disable', 'goals', '--skip-git-repo-check', '-m', model, '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"',
        '--output-schema', schema, '-o', outFile, ...files.flatMap(f => ['-i', f]), '-']
      const code = await new Promise(resolve => {
        const proc = spawn(codex[0], args, { cwd: dir, windowsHide: true })
        let err = ''
        proc.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-10000) })
        proc.stdout.on('data', () => {})
        const t = setTimeout(() => { proc.kill(); resolve({ code: -1, err: 'It took too long.' }) }, 300e3)
        proc.on('close', c => { clearTimeout(t); resolve({ code: c, err }) })
        proc.on('error', e => { clearTimeout(t); resolve({ code: -1, err: e.message }) })
        proc.stdin.end(prompt)
      })
      let out = null
      try { out = JSON.parse(fs.readFileSync(outFile, 'utf8')) } catch {}
      if (!out) return { status: 502, body: { error: /usage limit|rate limit/i.test(code.err) ? 'ChatGPT’s usage limit is reached for now; try again later.' : /log ?in|sign ?in|auth/i.test(code.err) ? 'The Assistant needs signing in to ChatGPT again (Settings › Assistant).' : 'The pictures couldn’t be looked at this time.' } }
      return { status: 200, body: out }
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  }

  // ---------- the scan, streamed to disk ----------
  function saveScan(req, res, send) {
    const len = Number(req.headers['content-length'] || 0)
    if (len > MAX_SCAN) return send(res, 413, { error: `That scan is ${Math.round(len / 2 ** 20)} MB; the most is ${MAX_SCAN / 2 ** 20} MB. Export a lighter one (fewer triangles or smaller textures).` })
    const tmp = path.join(DIR, `scan-${process.pid}-${Date.now()}.part`), out = fs.createWriteStream(tmp)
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
      const list = scans()
      if (list.length >= 30) { fs.rmSync(tmp, { force: true }); return send(res, 400, { error: 'That’s 30 scans already: remove one first.' }) }
      let n = list.length + 1
      while (list.some(s => s.id === `scan-${n}`)) n++
      const meta = { id: `scan-${n}`, name: str(decodeURIComponent(req.headers['x-name'] || `scan.${format}`), 120), size, at: Date.now(), format, ...placeOf({}) }
      fs.renameSync(tmp, fileOf(meta))
      write(LIST, [...list, meta])
      send(res, 200, { ok: true, scan: meta, scans: scans() })
    })
    out.on('error', e => { fs.rmSync(tmp, { force: true }); if (!res.headersSent) send(res, 500, { error: e.message }) })
    req.on('error', () => fs.rmSync(tmp, { force: true }))
  }

  return async function route(url, req, res, { send, readBody }) {
    const p = url.pathname
    const fu = /^\/vendor\/furniture\/([A-Za-z0-9]+)\.glb$/.exec(p)
    if (fu && req.method === 'GET') {
      const f = path.join(here, 'vendor', 'furniture', `${fu[1]}.glb`)
      if (!fs.existsSync(f)) return send(res, 404, { error: 'not found' }), true
      res.writeHead(200, { 'content-type': 'model/gltf-binary', 'cache-control': 'public, max-age=604800' })
      return void res.end(fs.readFileSync(f)) || true
    }
    const v = /^\/vendor\/three\/([\w.]+\.js)$/.exec(p)
    if (v && VENDOR.has(v[1]) && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=604800' })
      return void res.end(fs.readFileSync(path.join(here, 'vendor', 'three', v[1]))) || true
    }
    if (!p.startsWith('/api/house')) return false
    if (p === '/api/house/model.js' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' })
      return void res.end(fs.readFileSync(path.join(here, 'house-model.js'))) || true
    }
    if (p === '/api/house' && req.method === 'GET') return send(res, 200, { scans: scans(), plan: plan() }), true
    if (p === '/api/house/scan' && req.method === 'PUT') return saveScan(req, res, send), true
    const one = /^\/api\/house\/scan\/([a-z0-9-]+)(?:\.(glb|usdz|fbx))?$/.exec(p)
    if (one) {
      const list = scans(), s = list.find(x => x.id === one[1])
      if (!s) return send(res, 404, { error: 'There’s no scan with that id.' }), true
      if (one[2] && req.method === 'GET') {
        res.writeHead(200, { 'content-type': TYPES[s.format], 'content-length': fs.statSync(fileOf(s)).size, 'cache-control': 'no-cache' })
        fs.createReadStream(fileOf(s)).pipe(res)
        return true
      }
      if (!one[2] && req.method === 'DELETE') { fs.rmSync(fileOf(s), { force: true }); write(LIST, list.filter(x => x.id !== s.id)); return send(res, 200, { ok: true, scans: scans() }), true }
      if (!one[2] && req.method === 'POST') {
        const b = await readBody(req)
        const next = { ...s, ...(str(b.name, 120) ? { name: str(b.name, 120) } : {}), ...placeOf({ ...s, ...Object.fromEntries(['x', 'y', 'z', 'spin'].filter(k => b[k] !== undefined).map(k => [k, b[k]])) }) }
        write(LIST, list.map(x => (x.id === s.id ? next : x)))
        return send(res, 200, { ok: true, scan: next, scans: scans() }), true
      }
    }
    // Changes to the model by name, for the Assistant: { rooms: [{ id, name?, floor? }], objects: [{ id, kind?, label?, turn?, at?, size? } | { id, remove: true } | a new one], walls: [{ id, remove: true } | { id?, a, b }] }
    if (p === '/api/house/model' && req.method === 'POST') {
      const b = await readBody(req), cur = plan()
      if (!cur.model && typeof b.notes === 'string') { const clean = cleanPlan({ ...cur, notes: b.notes }); write(PLAN, clean); return send(res, 200, { ok: true, changed: ['notes'] }), true }
      if (!cur.model) return send(res, 409, { error: 'There’s no model yet: open the House tab with a scan added and choose Make model.' }), true
      const m = structuredClone(cur.model), changed = []
      const nextId = (list, p) => { let n = list.length + 1; while (list.some(y => y.id === `${p}${n}`)) n++; return `${p}${n}` }
      for (const r of Array.isArray(b.rooms) ? b.rooms : []) {
        const x = m.rooms.find(y => y.id === r?.id)
        if (!x) continue
        if (typeof r.name === 'string') { x.name = str(r.name, 40); if (r.auto === true) x.auto = true; else delete x.auto }
        if (MFLOORS.has(r.floor)) x.floor = r.floor
        if (r.walls === null || r.walls === '') delete x.walls; else if (HEX.test(r.walls)) x.walls = r.walls.toLowerCase()
        changed.push(x.id)
      }
      if (b.style && typeof b.style === 'object') { m.style = cleanStyle({ ...m.style, ...b.style }); changed.push('style') }
      // One room into two along a straight line (an open-plan kitchen and living room): axis u or v, at a position in the
      // model's frame; the part before the line keeps the room (named first), the part after is a new room (second).
      for (const sp of Array.isArray(b.splits) ? b.splits.slice(0, 10) : []) {
        const idx = m.rooms.findIndex(r => r.id === sp?.room), at = Number(sp?.at)
        if (idx < 0 || !['u', 'v'].includes(sp.axis) || !Number.isFinite(at)) continue
        const r = m.rooms[idx], g = m.grids?.[r.level ?? 0]
        if (!g?.w) continue
        const cells = []
        let k = 0
        for (let j = 0; j + 1 < g.rle.length; j += 2) { for (let n = 0; n < g.rle[j + 1]; n++) cells.push(g.rle[j]); k += g.rle[j + 1] }
        const me = idx + 1, newIdx = m.rooms.length + 1, part = [[0, 0, 0], [0, 0, 0]]
        for (let i = 0; i < cells.length; i++) {
          if (cells[i] !== me) continue
          const x = i % g.w, y = (i - x) / g.w, u = g.x0 + (x + 0.5) * g.cell, v = g.z0 + (y + 0.5) * g.cell
          const after = (sp.axis === 'u' ? u : v) >= at
          if (after) cells[i] = newIdx
          const pp = part[after ? 1 : 0]; pp[0]++; pp[1] += u; pp[2] += v
        }
        if (part[0][0] < 10 || part[1][0] < 10) continue // under 0.1 m² on a side: not a split
        const rle2 = []
        for (let i = 0; i < cells.length;) { let j = i; while (j < cells.length && cells[j] === cells[i]) j++; rle2.push(cells[i], j - i); i = j }
        g.rle = rle2
        const area = n => Math.round(n * g.cell * g.cell * 10) / 10, mid = pp => [Math.round(pp[1] / pp[0] * 100) / 100, Math.round(pp[2] / pp[0] * 100) / 100]
        if (typeof sp.first === 'string' && sp.first.trim()) { r.name = str(sp.first, 40); if (sp.auto !== true) delete r.auto; else r.auto = true }
        r.area = area(part[0][0]); r.at = mid(part[0])
        const id = nextId(m.rooms, 'r')
        m.rooms.push({ id, level: r.level ?? 0, name: str(sp.second, 40), ...(sp.auto === true ? { auto: true } : {}), floor: MFLOORS.has(sp.floor) ? sp.floor : r.floor, at: mid(part[1]), area: area(part[1][0]) })
        changed.push(r.id, id)
      }

      for (const o of Array.isArray(b.objects) ? b.objects : []) {
        const x = m.objects.find(y => y.id === o?.id)
        if (x && o.remove) { m.objects = m.objects.filter(y => y !== x); changed.push(x.id); continue }
        if (x) { for (const k of ['kind', 'label', 'turn', 'at', 'size', 'level']) if (o[k] !== undefined) x[k] = o[k]; changed.push(x.id); continue }
        if (!o?.id && MKINDS.has(o?.kind) && pt(o?.at)) { const id = nextId(m.objects, 'o'); m.objects.push({ id, level: Number.isInteger(o.level) ? o.level : m.main || 0, kind: o.kind, at: o.at, size: o.size || [0.8, 0.8, 0.8], turn: o.turn || 0, ...(o.label ? { label: o.label } : {}) }); changed.push(id) }
      }
      for (const w of Array.isArray(b.walls) ? b.walls : []) {
        const x = m.walls.find(y => y.id === w?.id)
        if (x && w.remove) { m.walls = m.walls.filter(y => y !== x); changed.push(x.id); continue }
        if (x && pt(w.a) && pt(w.b)) { x.a = w.a; x.b = w.b; changed.push(x.id); continue }
        if (!w?.id && pt(w?.a) && pt(w?.b)) { const id = nextId(m.walls, 'w'); m.walls.push({ id, level: Number.isInteger(w.level) ? w.level : m.main || 0, a: w.a, b: w.b }); changed.push(id) }
      }
      // Linking a thing to a device makes (or moves, or removes) the pin that belongs to it, on top of it.
      let pins = cur.pins
      for (const o of Array.isArray(b.objects) ? b.objects : []) {
        const x = m.objects.find(y => y.id === o?.id)
        const mine = pins.find(p => p.obj === o?.id)
        if (!x) { if (mine && o?.remove) pins = pins.filter(p => p !== mine); continue }
        const link = o.link === null ? null : o.link && KINDS.has(o.link.kind) ? o.link : mine ? { kind: mine.kind, target: mine.target } : undefined
        if (link === undefined) continue
        if (link === null) { pins = pins.filter(p => p !== mine); changed.push(x.id); continue }
        const pin = { id: mine?.id || `pin-${x.id}`, label: str(o.label ?? x.label ?? mine?.label, 60) || mine?.label || '', kind: link.kind, target: String(link.target || ''), room: roomAt(m, x.at, x.level), pos: topOf(m, x), obj: x.id }
        pins = mine ? pins.map(p => (p === mine ? pin : p)) : [...pins, pin]
      }
      const notes = typeof b.notes === 'string' ? b.notes : cur.notes
      if (typeof b.notes === 'string') changed.push('notes')
      const clean = cleanPlan({ ...cur, pins, notes, model: { ...m, at: Date.now() } })
      const lost = pins.filter(p => !clean.pins.some(q => q.id === p.id)).length
      if (lost) return send(res, 400, { error: 'That link isn’t right: a Home Assistant entity looks like light.kitchen; a network device is its hardware address.' }), true
      write(PLAN, clean)
      return send(res, 200, { ok: true, changed, model: clean.model }), true
    }
    if (p === '/api/house/plan' && req.method === 'POST') { const clean = cleanPlan(await readBody(req)); write(PLAN, clean); return send(res, 200, { ok: true, plan: clean }), true }
    if (p === '/api/house/identify' && req.method === 'POST') { const r = await identify(await readBody(req)); return send(res, r.status, r.body), true }
    if (p === '/api/house/devices' && req.method === 'GET') { const d = await devices(); return send(res, 200, { devices: d, paired: d.paired || [] }), true }
    if (p === '/api/house/live' && req.method === 'GET') return send(res, 200, await live()), true
    if (p === '/api/house/act' && req.method === 'POST') {
      // A TV that is off or asleep doesn't answer: that is said plainly, not as a timeout.
      const r = await act(await readBody(req)).catch(e => ({ status: 504, body: { error: /abort|timeout/i.test(e.message) ? 'It didn’t answer in time. Is it on and connected?' : e.message } }))
      return send(res, r.status >= 400 ? r.status : 200, r.body || {}), true
    }
    return send(res, 404, { error: 'not found' }), true
  }
}
