// Devices: every device you have and every way it reaches the hub, in one list.
//
//   GET  /api/devices                     -> { devices: [...], networks: [...], hubUrls: [...], at }
//   POST /api/devices/name                { key, name } names a device ('' goes back to the name it gives itself)
//   POST /api/devices/forget              { key } un-pairs it from LocalHub and stops listing what's left of it on the home network
//   POST /api/devices/join                { a, b } these two are one device
//   POST /api/devices/split               { key } this one isn't the same as the others it was put with
//   POST /api/devices/restore             { key } shows a forgotten device again
//   GET  /api/devices/qr?text=<url>       -> image/svg+xml, a QR code for a download or sign-in page
//
// Where each device comes from:
//   tailnets      `tailscale status --json` (a Headscale server shows as Headscale: same app, own login server),
//                 the other tailnets this computer is signed in to from `tailscale switch --list`, and WireGuard
//                 and ZeroTier when their tools are installed. Nothing here changes a tailnet: adding, removing and
//                 switching happen in Tailscale's own app or admin page, which the page links to.
//   paired        LocalHub's own pairing (/api/pair/devices, device-auth.mjs)
//   home network  the House tab's list (/api/house/devices): the router's neighbour table, reverse DNS, names given there
//
// One device shows once: a tailnet peer whose direct address is a home-network address, a paired device last seen
// from a tailnet or home address, and entries with the same distinctive name are put together. Join and Split fix
// the cases it gets wrong. Names, joins and when each device was last seen are kept in data/devices/devices.json.
import fs from 'node:fs'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { PORT, hubConfig } from './config.mjs'
import { IS_WIN } from './platform.mjs'
import { tailscalePath } from './platform.mjs'
import { isLocal } from './device-auth.mjs'
import qrcode from './vendor/qrcode.mjs'

const SEEN_FLUSH_MS = 60e3
const CACHE_MS = 10e3
const PAIRED_ONLINE_MS = 5 * 60e3
// Names too common to say two entries are the same device.
const GENERIC = new Set(['', 'localhost', 'phone', 'iphone', 'ipad', 'android', 'unknown', 'device', 'computer', 'pc', 'mac', 'laptop', 'desktop', 'router', 'thiscomputer', 'browser', 'tv'])
const KEY_RE = /^(self|ts:[\w.-]{1,80}|pair:[0-9a-f-]{36}|lan:[0-9a-f:]{17}|lan:ip:[\d.]{7,15}|wg:[\w+/=]{1,64}|zt:[0-9a-f]{10,16})$/i

const str = (v, n = 60) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, n)
export const normName = s => String(s || '').toLowerCase().replace(/\.(local|lan|home|localdomain)$/, '').replace(/[^a-z0-9]/g, '')
const hostOf = a => String(a || '').replace(/^\[|\]?:\d+$/g, '').replace(/\]$/, '')
const isTs = ip => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) || /^fd7a:115c:a1e0:/i.test(ip)
const PRIVATE_V4 = /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./
const OS_NAME = { windows: 'Windows', linux: 'Linux', macos: 'Mac', ios: 'iPhone or iPad', android: 'Android', freebsd: 'FreeBSD', tvos: 'Apple TV' }
export const kindOf = (os, name = '') => {
  const o = String(os || '').toLowerCase(), n = String(name || '').toLowerCase()
  if (/tv|fire|roku|chromecast/.test(n) || o === 'tvos') return 'tv'
  if (o === 'ios' || o === 'android' || /phone|pixel|galaxy/.test(n)) return /ipad|tab/.test(n) ? 'tablet' : 'phone'
  if (/ipad|tablet/.test(n)) return 'tablet'
  if (o === 'linux' || o === 'freebsd' || /server|nas|pi\b|raspberry/.test(n)) return /laptop|book/.test(n) ? 'laptop' : 'server'
  if (o === 'windows' || o === 'macos' || /laptop|book|desktop|pc/.test(n)) return /laptop|book/.test(n) ? 'laptop' : 'computer'
  return 'device'
}

/** `tailscale status --json` (+ prefs' ControlURL) -> one tailnet with its peers. */
export function parseTailscale(j, controlUrl = '') {
  if (!j || typeof j !== 'object') return null
  const label = p => {
    const dns = String(p.DNSName || '').replace(/\.$/, '')
    const first = dns.split('.')[0]
    return { dns, name: p.HostName && p.HostName !== 'localhost' ? p.HostName : first || p.HostName || '' }
  }
  const time = t => { const ms = Date.parse(t || ''); return ms > 0 ? ms : 0 }
  const node = (p, self) => {
    const { dns, name } = label(p)
    const ips = (p.TailscaleIPs || []).filter(Boolean)
    const lan = [...new Set([p.CurAddr, ...(p.Addrs || [])].map(hostOf).filter(ip => PRIVATE_V4.test(ip)))]
    return {
      id: String(p.ID || p.PublicKey || name).replace(/[^\w.-]/g, '').slice(0, 80),
      name, dns, os: String(p.OS || ''), ip: ips.find(ip => ip.includes('.')) || ips[0] || '', ips, lan,
      online: !!(self || p.Online), lastSeen: self || p.Online ? Date.now() : time(p.LastSeen),
      relay: p.CurAddr ? 'direct' : p.Relay ? `relayed (${p.Relay})` : '', exitNode: !!p.ExitNode, keyExpiry: time(p.KeyExpiry), self: !!self,
    }
  }
  const control = String(controlUrl || '')
  const headscale = !!control && !/controlplane\.tailscale\.com|login\.tailscale\.com/.test(control)
  const tn = j.CurrentTailnet || {}
  return {
    kind: headscale ? 'headscale' : 'tailscale',
    name: tn.Name || (headscale ? control.replace(/^https?:\/\//, '') : 'Tailscale'),
    suffix: tn.MagicDNSSuffix || j.MagicDNSSuffix || '',
    state: String(j.BackendState || ''),
    current: true,
    control: headscale ? control : '',
    self: j.Self ? node(j.Self, true) : null,
    peers: Object.values(j.Peer || {}).map(p => node(p, false)),
  }
}

/** `tailscale switch --list` -> [{ id, tailnet, account, current }] (every tailnet this computer is signed in to). */
export function parseSwitchList(text) {
  const out = []
  for (const line of String(text || '').split(/\r?\n/).slice(1)) {
    const m = /^(\S+)\s+(\S+)\s+(\S+?)(\*?)\s*$/.exec(line.trim())
    if (m) out.push({ id: m[1], tailnet: m[2], account: m[3], current: m[4] === '*' })
  }
  return out
}

/** `wg show all dump` -> one network per interface, with its peers. Peer lines have 9 fields, interface lines 5. */
export function parseWireguard(text, now = Date.now()) {
  const nets = new Map()
  for (const line of String(text || '').split(/\r?\n/)) {
    const f = line.split('\t')
    if (f.length === 5) nets.set(f[0], { kind: 'wireguard', name: f[0], current: true, peers: [] })
    else if (f.length >= 9) {
      const net = nets.get(f[0]) || nets.set(f[0], { kind: 'wireguard', name: f[0], current: true, peers: [] }).get(f[0])
      const shake = Number(f[5]) * 1000
      const ips = f[4].split(',').map(s => s.replace(/\/\d+$/, '')).filter(s => s && s !== '(none)')
      const ep = hostOf(f[3] === '(none)' ? '' : f[3])
      net.peers.push({ id: f[1].replace(/[^\w+/=]/g, '').slice(0, 64), name: '', os: '', ip: ips[0] || '', ips, lan: PRIVATE_V4.test(ep) ? [ep] : [], online: shake > 0 && now - shake < 3 * 60e3, lastSeen: shake || 0, relay: ep ? `endpoint ${ep}` : '' })
    }
  }
  return [...nets.values()]
}

/** `zerotier-cli listnetworks -j` -> the networks this computer is in (ZeroTier lists members only in its own web console). */
export function parseZerotier(j) {
  return (Array.isArray(j) ? j : []).map(n => ({ kind: 'zerotier', name: str(n.name || n.nwid || n.id, 60), id: String(n.nwid || n.id || ''), state: String(n.status || ''), current: true, address: (n.assignedAddresses || [])[0] || '', peers: [] }))
}

// Union-find over every entry's key.
function groups(keys) {
  const up = new Map(keys.map(k => [k, k]))
  const find = k => { while (up.get(k) !== k) { up.set(k, up.get(up.get(k))); k = up.get(k) } return k }
  const join = (a, b) => { if (!up.has(a) || !up.has(b)) return; const x = find(a), y = find(b); if (x !== y) up.set(y, x) }
  return { find, join }
}

/**
 * The one list. lan: [{ ip, mac, name, kind, here? }] (house.mjs), nets: parsed tailnets/WireGuard,
 * paired: [{ id, name, platform, created, lastSeen, lastAddress? }], store: { names, joins, apart, hidden, seen }.
 */
export function mergeDevices({ lan = [], nets = [], paired = [], store = {}, now = Date.now() }) {
  const names = store.names || {}, seen = store.seen || {}, hidden = new Set(store.hidden || []), apart = new Set(store.apart || [])
  const entries = []
  for (const d of lan) {
    if (d.here) { entries.push({ key: 'self', src: 'lan', d }); continue }
    entries.push({ key: d.mac ? `lan:${d.mac}` : `lan:ip:${d.ip}`, src: 'lan', d })
  }
  for (const net of nets) {
    if (net.self) entries.push({ key: 'self', src: 'net', net, d: net.self })
    for (const p of net.peers || []) entries.push({ key: `${net.kind === 'wireguard' ? 'wg' : net.kind === 'zerotier' ? 'zt' : 'ts'}:${p.id}`, src: 'net', net, d: p })
  }
  for (const p of paired) entries.push({ key: `pair:${p.id}`, src: 'pair', d: p })

  const keys = [...new Set(entries.map(e => e.key))]
  const g = groups(keys)
  const auto = (a, b) => { if (!apart.has(a) && !apart.has(b)) g.join(a, b) }
  // A home-network address seen as a peer's direct address, or as a paired device's last address.
  const byIp = new Map()
  for (const e of entries) if (e.src === 'lan') byIp.set(e.d.ip, e.key)
  for (const e of entries) if (e.src === 'net') for (const ip of [...(e.d.lan || []), ...(e.d.ips || [])]) if (byIp.has(ip)) auto(e.key, byIp.get(ip))
  for (const e of entries) {
    if (e.src === 'net') for (const ip of e.d.ips || []) byIp.set(ip, e.key)
  }
  for (const e of entries) if (e.src === 'pair' && e.d.lastAddress && byIp.has(e.d.lastAddress)) auto(e.key, byIp.get(e.d.lastAddress))
  // The same distinctive name from two places, when only one entry from each place has it.
  const byName = new Map()
  for (const e of entries) {
    const n = normName(names[e.key] || e.d.name)
    if (GENERIC.has(n) || n.length < 3) continue
    byName.set(n, [...(byName.get(n) || []), e])
  }
  for (const list of byName.values()) {
    const srcs = list.map(e => e.src)
    if (new Set(srcs).size === srcs.length) for (const e of list.slice(1)) auto(list[0].key, e.key)
  }
  for (const [a, b] of store.joins || []) g.join(a, b)

  const out = new Map()
  const rank = k => (k === 'self' ? 0 : k.startsWith('ts:') ? 1 : k.startsWith('pair:') ? 2 : k.startsWith('wg:') || k.startsWith('zt:') ? 3 : 4)
  for (const e of entries) {
    const root = g.find(e.key)
    if (!out.has(root)) out.set(root, { keys: [], via: [], parts: [] })
    const dev = out.get(root)
    if (!dev.keys.includes(e.key)) dev.keys.push(e.key)
    dev.parts.push(e)
  }
  const list = []
  for (const dev of out.values()) {
    dev.keys.sort((a, b) => rank(a) - rank(b))
    const key = dev.keys[0]
    let own = '', os = '', kind = '', online = false, last = 0, here = false
    const given = dev.keys.map(k => names[k]).find(Boolean)
    for (const e of dev.parts.sort((a, b) => rank(a.key) - rank(b.key))) {
      const d = e.d
      if (e.key === 'self') here = true
      if (e.src === 'net') {
        own ||= d.name
        os ||= d.os
        online ||= d.online
        last = Math.max(last, d.lastSeen || 0)
        dev.via.push({ net: e.net.kind, network: e.net.name, address: d.ip, dns: d.dns || '', online: !!d.online, how: d.relay || '', lastSeen: d.lastSeen || 0, key: e.key, exitNode: !!d.exitNode, keyExpiry: d.keyExpiry || 0 })
      } else if (e.src === 'pair') {
        own ||= d.name
        os ||= d.platform
        const on = now - (d.lastSeen || 0) < PAIRED_ONLINE_MS
        online ||= on
        last = Math.max(last, d.lastSeen || 0)
        dev.via.push({ net: 'paired', network: 'LocalHub', address: d.lastAddress || '', online: on, lastSeen: d.lastSeen || 0, since: d.created || 0, key: e.key, id: d.id })
      } else {
        own ||= d.kind === 'router' || d.here ? d.name : ''
        own ||= d.name
        if (d.kind === 'router') kind = 'router'
        online = true // it's in the router's table right now
        last = Math.max(last, now)
        dev.via.push({ net: 'lan', network: 'Home network', address: d.ip, mac: d.mac || '', online: true, how: d.kind === 'private' ? 'changes its address now and then (private Wi-Fi address)' : '', key: e.key })
      }
    }
    for (const k of dev.keys) last = Math.max(last, seen[k] || 0)
    const name = given || (here ? 'This computer' : own)
    list.push({
      key, keys: dev.keys, name, own: here ? 'This computer' : own, named: !!given, os: OS_NAME[String(os).toLowerCase()] || os,
      kind: here ? 'computer' : kind || kindOf(os, name), online, lastSeen: last, here,
      via: dev.via, paired: dev.via.some(v => v.net === 'paired'),
      hidden: dev.keys.every(k => hidden.has(k) || k.startsWith('lan:')) && dev.keys.some(k => hidden.has(k)),
    })
  }
  const order = d => (d.here ? 0 : d.online ? 1 : 2)
  return list.sort((a, b) => order(a) - order(b) || (b.via.length - a.via.length) || (!a.name - !b.name) || String(a.name).localeCompare(String(b.name)) || a.key.localeCompare(b.key))
}

export function create({ run, here }) {
  const DIR = path.join(here, 'data', 'devices')
  const FILE = path.join(DIR, 'devices.json')
  let store = null
  let seenDirty = false
  const load = () => {
    if (store) return store
    try { store = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { store = {} }
    store = { names: {}, joins: [], apart: [], hidden: [], seen: {}, ...store }
    return store
  }
  const save = () => {
    fs.mkdirSync(DIR, { recursive: true })
    const tmp = `${FILE}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2))
    fs.renameSync(tmp, FILE)
  }
  setInterval(() => { if (seenDirty) { seenDirty = false; save() } }, SEEN_FLUSH_MS).unref()

  const hub = async (p, init = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { ...init, headers: { 'x-hub': '1', 'content-type': 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(20e3) })
    let body = null
    try { body = await r.json() } catch {}
    return { status: r.status, body }
  }
  const json = async (file, args) => { const r = await run(file, args, { timeout: 10_000 }); if (!r.ok) return null; try { return JSON.parse(r.stdout) } catch { return null } }

  async function tailnets() {
    const ts = tailscalePath()
    if (!ts) return { nets: [], others: [], tailscale: false }
    const [status, prefs, sw] = await Promise.all([json(ts, ['status', '--json']), json(ts, ['debug', 'prefs']), run(ts, ['switch', '--list'], { timeout: 10_000 })])
    const net = parseTailscale(status, prefs?.ControlURL)
    const others = sw.ok ? parseSwitchList(sw.stdout) : []
    if (net) { const cur = others.find(o => o.current); if (cur) net.account = cur.account }
    return { nets: net ? [net] : [], others: others.filter(o => !o.current), tailscale: true }
  }
  const WG = () => [IS_WIN ? 'C:/Program Files/WireGuard/wg.exe' : '', '/usr/bin/wg', '/usr/local/bin/wg', '/opt/homebrew/bin/wg'].find(f => f && existsSync(f)) || ''
  const ZT = () => [IS_WIN ? 'C:/ProgramData/ZeroTier/One/zerotier-one_x64.exe' : '', '/usr/sbin/zerotier-cli', '/usr/local/bin/zerotier-cli'].find(f => f && existsSync(f)) || ''
  async function wireguard() {
    const wg = WG()
    if (!wg) return { nets: [], installed: false }
    const r = await run(wg, ['show', 'all', 'dump'], { timeout: 8000 })
    return { nets: r.ok ? parseWireguard(r.stdout) : [], installed: true, error: r.ok ? '' : 'WireGuard is installed, but reading its tunnels needs the hub to run as administrator.' }
  }
  async function zerotier() {
    const zt = ZT()
    if (!zt) return { nets: [], installed: false }
    const j = await json(zt, IS_WIN ? ['-q', 'listnetworks', '-j'] : ['listnetworks', '-j'])
    return { nets: parseZerotier(j), installed: true, error: j ? '' : 'ZeroTier is installed, but reading its networks needs the hub to run as administrator.' }
  }

  let cache = null, cacheAt = 0
  async function gather(trusted) {
    if (cache && Date.now() - cacheAt < CACHE_MS && cache.trusted === trusted) return cache
    const [t, wg, zt, house, pair] = await Promise.all([
      tailnets().catch(() => ({ nets: [], others: [], tailscale: false })),
      wireguard().catch(() => ({ nets: [] })),
      zerotier().catch(() => ({ nets: [] })),
      hub('/api/house/devices').catch(() => ({})),
      trusted ? hub('/api/pair/devices').catch(() => ({})) : {},
    ])
    const lan = house.body?.devices || []
    const paired = pair.body?.devices || []
    const nets = [...t.nets, ...wg.nets]
    const s = load()
    const devices = mergeDevices({ lan, nets, paired, store: s })
    // Remember when each was last online, so a device that goes away still says when it was here.
    const now = Date.now()
    for (const d of devices) if (d.online) for (const k of d.keys) { s.seen[k] = now; seenDirty = true }
    const cfg = hubConfig()
    const tsNet = t.nets[0]
    const urls = [
      ...(cfg.url ? [cfg.url.replace(/\/+$/, '')] : []),
      ...(cfg.access === 'tailnet' && tsNet?.self?.ip ? [`http://${tsNet.self.ip}:${PORT}`, ...(tsNet.self.dns ? [`http://${tsNet.self.dns}:${PORT}`] : [])] : []),
      ...(cfg.listen || []).filter(ip => typeof ip === 'string' && PRIVATE_V4.test(ip)).map(ip => `http://${ip}:${PORT}`),
    ]
    const networks = [
      ...t.nets.map(n => ({ kind: n.kind, name: n.name, current: true, state: n.state, account: n.account || '', address: n.self?.ip || '', dns: n.self?.dns || '', suffix: n.suffix, control: n.control, count: n.peers.length + 1, online: n.peers.filter(p => p.online).length + 1, hubOn: cfg.access === 'tailnet' })),
      ...t.others.map(o => ({ kind: 'tailscale', name: o.tailnet, current: false, account: o.account, state: 'Signed in, not in use', count: 0, online: 0 })),
      ...wg.nets.map(n => ({ kind: 'wireguard', name: n.name, current: true, state: 'Up', count: n.peers.length, online: n.peers.filter(p => p.online).length })),
      ...zt.nets.map(n => ({ kind: 'zerotier', name: n.name, current: true, state: n.state, address: n.address, id: n.id, count: 0, online: 0 })),
      { kind: 'lan', name: 'Home network', current: true, address: lan.find(d => d.here)?.ip || '', count: lan.length, online: lan.length, hubOn: (cfg.listen || []).some(ip => PRIVATE_V4.test(ip)) },
      { kind: 'paired', name: 'Paired with LocalHub', current: true, count: paired.length, online: paired.filter(p => now - p.lastSeen < PAIRED_ONLINE_MS).length, locked: !trusted },
    ]
    const tools = { tailscale: t.tailscale, wireguard: !!wg.installed, zerotier: !!zt.installed, notes: [wg.error, zt.error].filter(Boolean) }
    cache = { trusted, devices, networks, hubUrls: [...new Set(urls)], tools, at: now }
    cacheAt = now
    return cache
  }
  const fresh = () => { cache = null }

  const devKeys = async (key, trusted) => (await gather(trusted)).devices.find(d => d.keys.includes(key))

  return async function route(url, req, res, { send, readBody }) {
    const p = url.pathname
    if (p !== '/api/devices' && !p.startsWith('/api/devices/')) return false
    const trusted = isLocal(req) || !!req.hubDevice
    if (p === '/api/devices' && req.method === 'GET') {
      if (url.searchParams.has('fresh')) fresh()
      const g = await gather(trusted)
      return send(res, 200, { devices: g.devices, networks: g.networks, hubUrls: g.hubUrls, tools: g.tools, at: g.at }), true
    }
    if (p === '/api/devices/qr' && req.method === 'GET') {
      const text = url.searchParams.get('text') || ''
      if (!/^(https?:\/\/|localhub:\/\/)[^\s]{1,300}$/.test(text)) return send(res, 400, { error: 'A QR code is made for a web address.' }), true
      const q = qrcode(0, 'M')
      q.addData(text)
      q.make()
      return send(res, 200, q.createSvgTag({ cellSize: 6, margin: 12, scalable: true }), 'image/svg+xml'), true
    }
    if (req.method !== 'POST') return send(res, 404, { error: 'not found' }), true
    const body = await readBody(req)
    const key = String(body.key || '')
    const s = load()
    if (p === '/api/devices/name') {
      if (!KEY_RE.test(key)) return send(res, 400, { error: 'No such device.' }), true
      const name = str(body.name, 40)
      const dev = await devKeys(key, trusted)
      for (const k of dev?.keys || [key]) delete s.names[k]
      if (name) s.names[key] = name
      // A paired device takes the name too, so it says the same on the phone.
      const pair = (dev?.keys || []).find(k => k.startsWith('pair:'))
      if (pair && name && trusted) await hub(`/api/pair/devices/${pair.slice(5)}/rename`, { method: 'POST', body: JSON.stringify({ name }) }).catch(() => {})
      save(); fresh()
      return send(res, 200, { ok: true }), true
    }
    if (p === '/api/devices/forget') {
      const dev = await devKeys(key, trusted)
      if (!dev) return send(res, 404, { error: 'No such device.' }), true
      if (dev.here) return send(res, 400, { error: 'This is the computer the hub runs on.' }), true
      if (!dev.keys.some(k => k.startsWith('pair:') || k.startsWith('lan:'))) return send(res, 400, { error: 'It is only on your tailnet. The hub never changes your tailnet: remove it in Tailscale’s admin page.' }), true
      let unpaired = 0
      for (const k of dev.keys.filter(k => k.startsWith('pair:'))) {
        if (!trusted) return send(res, 401, { error: 'Un-pair devices from this computer, or from a paired device.' }), true
        const r = await hub(`/api/pair/devices/${k.slice(5)}/remove`, { method: 'POST', body: '{}' })
        if (r.status !== 200 && r.status !== 404) return send(res, 502, { error: r.body?.error || 'Couldn’t un-pair it.' }), true
        unpaired++
      }
      for (const k of dev.keys) if (k.startsWith('lan:') && !s.hidden.includes(k)) s.hidden.push(k)
      s.hidden = s.hidden.slice(-500)
      const tailnet = dev.via.filter(v => v.net === 'tailscale' || v.net === 'headscale' || v.net === 'wireguard').map(v => v.network)
      save(); fresh()
      return send(res, 200, { ok: true, unpaired, stillOn: [...new Set(tailnet)] }), true
    }
    if (p === '/api/devices/restore') {
      const dev = await devKeys(key, trusted)
      s.hidden = s.hidden.filter(k => !(dev?.keys || [key]).includes(k))
      save(); fresh()
      return send(res, 200, { ok: true }), true
    }
    if (p === '/api/devices/join') {
      const a = String(body.a || ''), b = String(body.b || '')
      if (!KEY_RE.test(a) || !KEY_RE.test(b) || a === b) return send(res, 400, { error: 'Pick two different devices.' }), true
      s.joins = [...s.joins.filter(([x, y]) => !(x === a && y === b)), [a, b]].slice(-300)
      s.apart = s.apart.filter(k => k !== a && k !== b)
      save(); fresh()
      return send(res, 200, { ok: true }), true
    }
    if (p === '/api/devices/split') {
      if (!KEY_RE.test(key)) return send(res, 400, { error: 'No such device.' }), true
      s.joins = s.joins.filter(([x, y]) => x !== key && y !== key)
      if (!s.apart.includes(key)) s.apart.push(key)
      save(); fresh()
      return send(res, 200, { ok: true }), true
    }
    return send(res, 404, { error: 'not found' }), true
  }
}
