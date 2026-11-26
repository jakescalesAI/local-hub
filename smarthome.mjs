// Smart home: the things in the home that can be seen and switched, in one list, with one rule for what asks first.
//
//   GET    /api/smart                      -> { things: [Thing], ha: { connected, error? }, local: [Device] }   ?sensors=1 adds sensors
//   POST   /api/smart/act                  { id, action, value? } does it, or answers 428 { id, what } when a card must say yes first
//   POST   /api/smart/devices              { name, kind: kasa|shelly|wol, host?, mac? } adds a device on the home network
//   DELETE /api/smart/devices/<id>         forgets one
//   GET    /api/smart/discover             -> { kasa: [{ host, name, model, on }] } TP-Link Kasa plugs that answer on the home network
//   GET|POST /api/connections/confirm/<id> the card for a smart-home ask (shared with Connections, so the chat's card, the House
//                                          tab and this tab all answer it the same way; any other id falls through to Connections)
//
// Where things come from:
//   Home Assistant (the hub of hubs): lights, switches, plugs, garage doors, locks, thermostats, speakers (Alexa through HA's
//     own integrations), cars and chargers (Tesla Fleet, Wallbox and the rest). Read and written through Connections, so the
//     token stays there and Connections' own permission (off / ask / allow) still counts.
//   Kasa plugs (TP-Link's local protocol on port 9999, the older firmware that needs no account), Shelly relays (their local
//     HTTP API, Gen 1 and Gen 2+), and Wake-on-LAN for computers. These live in data/smart.json and never leave the home network.
//
// What asks first (a card the user answers; a typed yes never counts): anything that opens, unlocks, starts charging, turns on,
// wakes, presses a button or runs a scene or script. A garage door, a gate or a lock always asks, both ways. Turning off,
// closing a cover that isn't a garage and stopping need no card from here, but Connections may still ask for Home Assistant.
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import dgram from 'node:dgram'
import crypto from 'node:crypto'
import { PORT } from './config.mjs'

const ASK_LIFE = 10 * 60e3
const KINDS = new Set(['kasa', 'shelly', 'wol'])
const MAC_RE = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n)

// ---------- the rules (pure, tested) ----------

// Only addresses on the home network: a private IPv4 address, or a name ending in .local or .lan (or a bare name).
export function homeHost(h) {
  const v = String(h || '').trim().toLowerCase()
  if (/^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(v)) return v.split('.').every(n => +n <= 255) ? v : ''
  if (/^[a-z0-9]([a-z0-9-]{0,62})(\.(local|lan|home|internal))?$/.test(v) && !/^\d+$/.test(v)) return v
  return ''
}
export const normMac = m => (MAC_RE.test(String(m || '').trim()) ? String(m).trim().toLowerCase().replace(/-/g, ':') : '')

// What a Home Assistant entity is, from its domain, device class and name.
export function kindOf(entityId, attrs = {}) {
  const [domain] = String(entityId).split('.')
  const words = `${entityId} ${attrs.friendly_name || ''}`.toLowerCase()
  const dc = String(attrs.device_class || '').toLowerCase()
  if (domain === 'cover') return ['garage', 'gate'].includes(dc) || /garage|gate/.test(words) ? 'garage' : 'cover'
  if (domain === 'lock') return 'lock'
  if (domain === 'climate') return 'climate'
  if (domain === 'media_player') return /echo|alexa/.test(words) ? 'speaker' : 'media'
  if (domain === 'vacuum') return 'vacuum'
  if (domain === 'scene' || domain === 'script') return 'scene'
  if (domain === 'button') return 'button'
  if (domain === 'light') return 'light'
  if (['switch', 'input_boolean', 'fan'].includes(domain)) return /charg|wallbox|evse|chargepoint/.test(words) ? 'charger' : domain === 'fan' ? 'fan' : 'switch'
  if (['sensor', 'binary_sensor', 'device_tracker'].includes(domain)) return /battery|range|charg|tesla|car\b|vehicle/.test(words) ? 'car' : 'sensor'
  return ''
}

// What can be done to each kind, and the Home Assistant action for each.
const HA_ACTIONS = {
  light: { on: 'turn_on', off: 'turn_off', toggle: 'toggle' },
  switch: { on: 'turn_on', off: 'turn_off', toggle: 'toggle' },
  fan: { on: 'turn_on', off: 'turn_off', toggle: 'toggle' },
  charger: { start: 'turn_on', stop: 'turn_off' },
  cover: { open: 'open_cover', close: 'close_cover', stop: 'stop_cover' },
  garage: { open: 'open_cover', close: 'close_cover', stop: 'stop_cover' },
  lock: { lock: 'lock', unlock: 'unlock' },
  climate: { on: 'turn_on', off: 'turn_off', set: 'set_temperature' },
  media: { on: 'turn_on', off: 'turn_off', play: 'media_play', pause: 'media_pause' },
  speaker: { play: 'media_play', pause: 'media_pause', volume: 'volume_set' },
  vacuum: { start: 'start', stop: 'stop', dock: 'return_to_base' },
  scene: { run: 'turn_on' },
  button: { press: 'press' },
}
export const actionsFor = kind => Object.keys(HA_ACTIONS[kind] || {})
// input_boolean and switch share turn_on; scripts run with turn_on too.
export function haCall(entityId, kind, action, value) {
  const domain = String(entityId).split('.')[0]
  const service = HA_ACTIONS[kind]?.[action]
  if (!service) return null
  const data = { entity_id: entityId }
  if (action === 'set') { if (!Number.isFinite(+value) || +value < 5 || +value > 95) return null; data.temperature = +value }
  if (action === 'volume') { if (!Number.isFinite(+value) || +value < 0 || +value > 100) return null; data.volume_level = Math.round(+value) / 100 }
  return { domain, service, ...data }
}

const ALWAYS = new Set(['garage', 'lock'])
const RISKY = new Set(['on', 'toggle', 'open', 'unlock', 'start', 'wake', 'press', 'run', 'set', 'play', 'volume'])
// Does this need a card before it happens? A garage door or a lock always does.
export const needsCard = (kind, action) => ALWAYS.has(kind) || RISKY.has(action)

// Plain words for a thing's state.
export function stateText(kind, s, attrs = {}) {
  const unit = attrs.unit_of_measurement ? ` ${attrs.unit_of_measurement}` : ''
  if (s === 'unavailable' || s === 'unknown') return s === 'unknown' ? 'Unknown' : 'Not reachable'
  if (kind === 'climate') return `${s}${attrs.current_temperature != null ? ` · ${attrs.current_temperature}°` : ''}${attrs.temperature != null ? ` → ${attrs.temperature}°` : ''}`
  if (kind === 'charger') return s === 'on' ? 'Charging' : 'Not charging'
  if (kind === 'garage' || kind === 'cover') return { open: 'Open', closed: 'Closed', opening: 'Opening…', closing: 'Closing…' }[s] || s
  if (kind === 'lock') return { locked: 'Locked', unlocked: 'Unlocked', locking: 'Locking…', unlocking: 'Unlocking…', jammed: 'Jammed' }[s] || s
  if (kind === 'media' || kind === 'speaker') return `${s[0]?.toUpperCase() || ''}${s.slice(1)}${attrs.media_title ? ` · ${attrs.media_title}` : ''}`
  if (kind === 'light' || kind === 'switch' || kind === 'fan') return s === 'on' ? 'On' : s === 'off' ? 'Off' : s
  return `${s}${unit}`
}
const isOn = (kind, s) => ['on', 'open', 'opening', 'unlocked', 'playing', 'heat', 'cool', 'heat_cool', 'auto', 'cleaning'].includes(s) || (kind === 'climate' && s !== 'off')

// One Home Assistant state as a thing in the list.
export function fromHa(st, { sensors = false } = {}) {
  const id = String(st?.entity_id || '')
  if (!/^[a-z_]+\.[\w]+$/.test(id)) return null
  const a = st.attributes || {}
  const kind = kindOf(id, a)
  // Plain sensors only when asked for; a car's battery, range and charging state always show.
  if (!kind || (kind === 'sensor' && !sensors)) return null
  return {
    id: `ha:${id}`, source: 'ha', entity: id, kind, name: str(a.friendly_name || id, 80),
    state: str(st.state, 40), on: isOn(kind, st.state), text: stateText(kind, String(st.state || ''), a),
    actions: actionsFor(kind), ...(a.temperature != null ? { setTo: a.temperature } : {}),
  }
}

// ---------- TP-Link Kasa (local protocol: JSON with an XOR autokey, key 171; TCP has a 4-byte length first) ----------
export function kasaEncrypt(text, tcp = true) {
  const b = Buffer.from(text, 'utf8')
  let k = 171
  const out = Buffer.alloc(b.length)
  for (let i = 0; i < b.length; i++) { out[i] = b[i] ^ k; k = out[i] }
  if (!tcp) return out
  const len = Buffer.alloc(4)
  len.writeUInt32BE(b.length)
  return Buffer.concat([len, out])
}
export function kasaDecrypt(buf) {
  let k = 171
  const out = Buffer.alloc(buf.length)
  for (let i = 0; i < buf.length; i++) { out[i] = buf[i] ^ k; k = buf[i] }
  return out.toString('utf8')
}
function kasaSend(host, cmd, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port: 9999 })
    let got = Buffer.alloc(0), done = false
    const end = (e, v) => { if (done) return; done = true; sock.destroy(); e ? reject(e) : resolve(v) }
    sock.setTimeout(timeout, () => end(new Error('It didn’t answer in time. Is it plugged in and on the home network?')))
    sock.on('connect', () => sock.write(kasaEncrypt(JSON.stringify(cmd))))
    sock.on('data', d => {
      got = Buffer.concat([got, d])
      if (got.length >= 4 && got.length >= 4 + got.readUInt32BE(0)) { try { end(null, JSON.parse(kasaDecrypt(got.subarray(4, 4 + got.readUInt32BE(0))))) } catch (e) { end(e) } }
    })
    sock.on('error', e => end(new Error(e.code === 'ECONNREFUSED' ? 'It refused the connection: newer Kasa firmware needs Home Assistant’s TP-Link integration instead.' : e.message)))
  })
}
function kasaDiscover(timeout = 2500) {
  return new Promise(resolve => {
    const found = new Map()
    const sock = dgram.createSocket('udp4')
    const done = () => { try { sock.close() } catch {}; resolve([...found.values()]) }
    sock.on('error', done)
    sock.on('message', (msg, from) => {
      try {
        const s = JSON.parse(kasaDecrypt(msg))?.system?.get_sysinfo
        if (s && homeHost(from.address)) found.set(from.address, { host: from.address, name: str(s.alias, 60), model: str(s.model, 40), on: s.relay_state === 1, mac: normMac(s.mac || s.mic_mac?.replace(/(..)(?!$)/g, '$1:')) })
      } catch {}
    })
    sock.bind(() => {
      sock.setBroadcast(true)
      sock.send(kasaEncrypt('{"system":{"get_sysinfo":{}}}', false), 9999, '255.255.255.255')
      setTimeout(done, timeout)
    })
  })
}

// ---------- Shelly (local HTTP: Gen 1 /relay/0, Gen 2+ /rpc/Switch.*) ----------
async function shellyGet(host, p, timeout = 3000) {
  const r = await fetch(`http://${host}${p}`, { signal: AbortSignal.timeout(timeout), redirect: 'error' })
  if (r.status === 401) throw new Error('It has a password set: add it through Home Assistant’s Shelly integration instead.')
  if (!r.ok) throw new Error(`It answered ${r.status}.`)
  return r.json()
}
async function shellyGen(host) {
  const info = await shellyGet(host, '/shelly')
  return info?.gen >= 2 ? 2 : 1
}

// ---------- Wake-on-LAN ----------
export function magicPacket(mac) {
  const m = normMac(mac)
  if (!m) return null
  const hw = Buffer.from(m.replace(/:/g, ''), 'hex')
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(hw)])
}
function udpSend(buf, port, address) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4')
    sock.on('error', e => { try { sock.close() } catch {}; reject(e) })
    sock.bind(() => { sock.setBroadcast(true); sock.send(buf, port, address, e => { sock.close(); e ? reject(e) : resolve() }) })
  })
}
// A computer is awake when one of its usual ports answers.
function reachable(host, ports = [445, 3389, 22, 5900], timeout = 700) {
  return Promise.all(ports.map(port => new Promise(resolve => {
    const s = net.connect({ host, port })
    const end = v => { s.destroy(); resolve(v) }
    s.setTimeout(timeout, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false))
  }))).then(r => r.some(Boolean))
}

// Home Assistant on the home network, before it is connected: its usual name, then every address the network table
// knows, on its port 8123. Home Assistant's own page says so in /manifest.json. -> 'http://…:8123' or ''
async function findHa(addresses = []) {
  const looks = async base => {
    try {
      const r = await fetch(`${base}/manifest.json`, { signal: AbortSignal.timeout(1500) })
      const j = await r.json()
      return /home assistant/i.test(`${j.name} ${j.short_name}`) ? base : ''
    } catch { return '' }
  }
  const tries = ['http://homeassistant.local:8123', ...addresses.filter(a => /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a)).map(a => `http://${a}:8123`)]
  const found = await Promise.all(tries.slice(0, 64).map(looks))
  return found.find(Boolean) || ''
}
export const realIo = { kasaSend, kasaDiscover, shellyGet, shellyGen, udpSend, reachable, findHa }

// ---------- the module ----------
// hub(path, init) -> { status, body } talks to this hub (Connections); io does the home-network calls. Both can be stubbed.
export function createSmart({ file, hub, io = realIo }) {
  const asks = new Map()
  const read = () => { try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(d?.devices) ? d.devices : [] } catch { return [] } }
  const write = devices => { fs.mkdirSync(path.dirname(file), { recursive: true }); const t = `${file}.tmp`; fs.writeFileSync(t, JSON.stringify({ devices }, null, 2)); fs.renameSync(t, file) }
  const fail = (message, status = 400) => Object.assign(new Error(message), { status })

  function addDevice(b = {}) {
    const kind = KINDS.has(b.kind) ? b.kind : ''
    if (!kind) throw fail('kind is kasa, shelly or wol.')
    const host = b.host ? homeHost(b.host) : ''
    if (b.host && !host) throw fail('That isn’t an address on the home network (like 192.168.1.40 or plug.local).')
    const mac = b.mac ? normMac(b.mac) : ''
    if (kind !== 'wol' && !host) throw fail('A plug needs its address on the home network.')
    if (kind === 'wol' && !mac) throw fail('Wake-on-LAN needs the computer’s hardware (MAC) address, like 3c:22:fb:12:34:56.')
    const list = read()
    if (list.length >= 100) throw fail('That’s as many as this list holds.')
    const id = `${kind}-${crypto.randomBytes(3).toString('hex')}`
    const d = { id, kind, name: str(b.name, 60) || (kind === 'wol' ? 'Computer' : 'Plug'), ...(host ? { host } : {}), ...(mac ? { mac } : {}) }
    write([...list, d])
    return d
  }
  function removeDevice(id) {
    const list = read()
    if (!list.some(d => d.id === id)) throw fail('There’s no device with that id.', 404)
    write(list.filter(d => d.id !== id))
    return { ok: true }
  }

  async function localState(d) {
    const base = { id: `${d.kind}:${d.id}`, source: d.kind, device: d.id, name: d.name, ...(d.host ? { host: d.host } : {}), ...(d.mac ? { mac: d.mac } : {}) }
    try {
      if (d.kind === 'kasa') {
        const s = (await io.kasaSend(d.host, { system: { get_sysinfo: {} } }))?.system?.get_sysinfo || {}
        const on = s.relay_state === 1
        return { ...base, kind: 'switch', on, state: on ? 'on' : 'off', text: on ? 'On' : 'Off', actions: ['on', 'off', 'toggle'] }
      }
      if (d.kind === 'shelly') {
        const gen = await io.shellyGen(d.host)
        const on = gen >= 2 ? !!(await io.shellyGet(d.host, '/rpc/Switch.GetStatus?id=0'))?.output : !!(await io.shellyGet(d.host, '/relay/0'))?.ison
        return { ...base, kind: 'switch', gen, on, state: on ? 'on' : 'off', text: on ? 'On' : 'Off', actions: ['on', 'off', 'toggle'] }
      }
      const awake = d.host ? await io.reachable(d.host) : null
      return { ...base, kind: 'computer', on: !!awake, state: awake ? 'on' : awake === false ? 'off' : 'unknown', text: awake ? 'Awake' : awake === false ? 'Asleep or off' : 'Add its address to see if it’s awake', actions: ['wake'] }
    } catch (e) {
      return { ...base, kind: d.kind === 'wol' ? 'computer' : 'switch', on: false, state: 'unavailable', text: 'Not reachable', error: str(e.message, 200), actions: d.kind === 'wol' ? ['wake'] : ['on', 'off', 'toggle'] }
    }
  }

  let haCache = { at: 0, body: null }
  async function haStates() {
    if (Date.now() - haCache.at < 3000 && haCache.body) return haCache.body
    const r = await hub('/api/connections/call', { method: 'POST', body: JSON.stringify({ connection: 'homeassistant', action: 'list_states' }) }).catch(e => ({ status: 0, body: { error: e.message } }))
    let data = r.body?.data
    try { if (typeof data === 'string') data = JSON.parse(data) } catch { data = null }
    const body = r.status === 200 && Array.isArray(data) ? { connected: true, states: data }
      : { connected: false, states: [], error: r.status === 409 || r.status === 404 ? 'Home Assistant isn’t connected: connect it in Settings › Services.' : str(r.body?.error || 'Home Assistant didn’t answer.', 200) }
    haCache = { at: Date.now(), body }
    return body
  }

  // Looked for at most once a minute, and only while it isn't connected.
  let haLook = { at: 0, found: '' }
  async function lookForHa() {
    if (!io.findHa || Date.now() - haLook.at < 60e3) return haLook.found
    haLook.at = Date.now()
    const table = await hub('/api/house/devices').then(r => (r.body?.devices || []).map(d => d.ip).filter(Boolean)).catch(() => [])
    haLook.found = await io.findHa(table).catch(() => '')
    return haLook.found
  }
  async function list({ sensors = false } = {}) {
    const [ha, local] = await Promise.all([haStates(), Promise.all(read().map(localState))])
    const things = [...ha.states.map(s => fromHa(s, { sensors })).filter(Boolean), ...local]
    const found = ha.connected ? '' : await lookForHa()
    return { things, ha: { connected: ha.connected, ...(ha.error ? { error: ha.error } : {}), ...(found ? { found } : {}) }, local: read() }
  }

  async function find(id) {
    const m = /^(ha|kasa|shelly|wol):(.+)$/.exec(String(id || ''))
    if (!m) throw fail('That isn’t a smart-home id: use one from the list, like ha:light.kitchen or kasa:kasa-1a2b3c.', 404)
    if (m[1] === 'ha') {
      const r = await hub('/api/connections/call', { method: 'POST', body: JSON.stringify({ connection: 'homeassistant', action: 'get_state', params: { entity_id: m[2] } }) })
      if (r.status >= 400) throw fail(r.body?.error || 'Home Assistant didn’t answer.', r.status === 409 ? 409 : r.status === 404 ? 404 : 502)
      let s = r.body?.data
      try { if (typeof s === 'string') s = JSON.parse(s) } catch { s = null }
      const t = fromHa(s || {}, { sensors: true })
      if (!t) throw fail('That entity can’t be controlled from here.', 404)
      return t
    }
    const d = read().find(x => x.id === m[2] && x.kind === m[1])
    if (!d) throw fail('There’s no device with that id.', 404)
    return { ...(await localState(d)), _dev: d }
  }

  // The thing's own words for what is about to happen, for the card.
  const VERB = { on: 'Turn on', off: 'Turn off', toggle: 'Switch', open: 'Open', close: 'Close', stop: 'Stop', lock: 'Lock', unlock: 'Unlock', start: 'Start', wake: 'Wake', press: 'Press', run: 'Run', set: 'Set', play: 'Play', pause: 'Pause', volume: 'Set the volume of', dock: 'Send home' }
  const what = (t, action, value) => {
    const verb = t.kind === 'charger' && action === 'start' ? 'Start charging' : t.kind === 'charger' && action === 'stop' ? 'Stop charging' : VERB[action] || action
    const tail = action === 'set' ? ` to ${value}°` : action === 'volume' ? ` to ${value}%` : ''
    return `${verb} ${t.name}${tail}?`
  }
  const via = t => (t.source === 'ha' ? `Home Assistant · ${t.entity}` : t.source === 'wol' ? `Wake-on-LAN · ${t.mac}` : `${t.source === 'kasa' ? 'Kasa plug' : 'Shelly'} · ${t.host}`)

  // Doing it, once allowed (or when it needs no card).
  async function run(t, action, value, allowed) {
    if (t.source === 'ha') {
      const call = haCall(t.entity, t.kind, action, value)
      if (!call) throw fail(`${t.name} can’t do that. It can: ${t.actions.join(', ')}.`)
      const { domain, service, ...params } = call
      const r = await hub('/api/connections/call', { method: 'POST', body: JSON.stringify({ connection: 'homeassistant', action: 'call_service', params: { domain, service, ...params } }) })
      if (r.status === 428 && r.body?.id) {
        // Connections asks too. The user already said yes on this card, so that one is answered here; otherwise its own card goes up.
        if (allowed) {
          const c = await hub(`/api/connections/confirm/${r.body.id}`, { method: 'POST', body: JSON.stringify({ allow: true }) })
          if (c.body?.ok === false) throw fail(c.body.message || 'Home Assistant refused it.', 502)
          return { ok: true, message: `${what(t, action, value).replace(/\?$/, '')}: done.` }
        }
        return { ask: makeAsk(t, action, value) }
      }
      if (r.status >= 400) throw fail(r.body?.error || `Home Assistant answered ${r.status}.`, r.status === 403 ? 403 : 502)
      haCache.at = 0
      return { ok: true, message: `${what(t, action, value).replace(/\?$/, '')}: done.` }
    }
    const d = t._dev
    if (t.source === 'wol') {
      if (action !== 'wake') throw fail('A computer can only be woken from here.')
      const pkt = magicPacket(d.mac)
      const bcast = d.host && /^\d/.test(d.host) ? d.host.replace(/\.\d+$/, '.255') : '255.255.255.255'
      await io.udpSend(pkt, 9, bcast)
      if (bcast !== '255.255.255.255') await io.udpSend(pkt, 9, '255.255.255.255').catch(() => {})
      return { ok: true, message: `Sent the wake-up to ${t.name}. It takes a few seconds to come on.` }
    }
    if (!['on', 'off', 'toggle'].includes(action)) throw fail('A plug can be turned on, off or toggled.')
    const on = action === 'toggle' ? !t.on : action === 'on'
    if (t.source === 'kasa') await io.kasaSend(d.host, { system: { set_relay_state: { state: on ? 1 : 0 } } })
    else if ((t.gen || await io.shellyGen(d.host)) >= 2) await io.shellyGet(d.host, `/rpc/Switch.Set?id=0&on=${on}`)
    else await io.shellyGet(d.host, `/relay/0?turn=${on ? 'on' : 'off'}`)
    return { ok: true, on, message: `${t.name} is ${on ? 'on' : 'off'}.` }
  }

  function makeAsk(t, action, value) {
    const id = crypto.randomBytes(16).toString('hex')
    const w = what(t, action, value)
    for (const [k, a] of asks) if (a.expires < Date.now()) asks.delete(k)
    asks.set(id, { what: w, label: via(t), expires: Date.now() + ASK_LIFE, step: async () => run(await find(t.id), action, value, true) })
    return { id, what: w, error: `${w} A card is on screen. Stop here and wait for the user. Only the card’s Allow counts, and a typed yes doesn’t.` }
  }

  async function act({ id, action, value } = {}) {
    const t = await find(id)
    action = String(action || '')
    // A toggle on something that must ask both ways is said plainly instead, so the card names the real step.
    if (action === 'toggle' && ALWAYS.has(t.kind)) throw fail(`Say which: ${t.actions.join(' or ')}.`)
    if (t.kind === 'garage' && ['on', 'off'].includes(action)) throw fail('Say open or close for a garage door.')
    if (t.kind === 'lock' && ['on', 'off'].includes(action)) throw fail('Say lock or unlock.')
    if (!t.actions.includes(action)) throw fail(`${t.name} can’t do “${str(action, 20)}”. It can: ${t.actions.join(', ')}.`)
    if (needsCard(t.kind, action)) return { ask: makeAsk(t, action, value) }
    return run(t, action, value, false)
  }

  async function confirm(id, allow) {
    const a = asks.get(id)
    if (!a || a.expires < Date.now()) return null
    asks.delete(id) // one answer, so a yes can't be used twice
    if (allow !== true) return { ok: true, allowed: false }
    try { return { allowed: true, ...await a.step(), message: a.what.replace(/\?$/, ': done.') } } catch (e) { return { ok: false, allowed: true, message: e.message } }
  }

  return { list, act, confirm, addDevice, removeDevice, asks, discover: () => io.kasaDiscover() }
}

export function create({ here }) {
  const hub = async (p, init = {}) => {
    const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { ...init, headers: { 'x-hub': '1', 'content-type': 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(20e3) })
    let body = null
    try { body = await r.json() } catch {}
    return { status: r.status, body }
  }
  const smart = createSmart({ file: path.join(here, 'data', 'smart.json'), hub })
  return async function route(url, req, res, { send, readBody }) {
    const p = url.pathname
    const conf = /^\/api\/connections\/confirm\/([0-9a-f]{32})$/.exec(p)
    if (conf) {
      const a = smart.asks.get(conf[1])
      if (!a) return false // Connections' own
      if (req.method === 'GET') return send(res, a.expires < Date.now() ? 404 : 200, a.expires < Date.now() ? { error: 'That ask has run out.' } : { what: a.what, label: a.label }), true
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }), true
      const out = await smart.confirm(conf[1], (await readBody(req).catch(() => ({})))?.allow)
      return send(res, out ? 200 : 404, out || { error: 'That ask has run out.' }), true
    }
    if (!p.startsWith('/api/smart')) return false
    const go = async fn => {
      try {
        const out = await fn()
        if (out?.ask) return send(res, 428, { error: out.ask.error, needsConfirmation: true, id: out.ask.id, what: out.ask.what }), true
        return send(res, 200, out), true
      } catch (e) { return send(res, e.status || 500, { error: e.message }), true }
    }
    if (p === '/api/smart' && req.method === 'GET') return go(() => smart.list({ sensors: url.searchParams.get('sensors') === '1' }))
    if (p === '/api/smart/act' && req.method === 'POST') return go(async () => smart.act(await readBody(req)))
    if (p === '/api/smart/devices' && req.method === 'POST') return go(async () => smart.addDevice(await readBody(req)))
    const del = /^\/api\/smart\/devices\/([a-z]+-[0-9a-f]{6})$/.exec(p)
    if (del && req.method === 'DELETE') return go(async () => smart.removeDevice(del[1]))
    if (p === '/api/smart/discover' && req.method === 'GET') return go(async () => ({ kasa: await smart.discover() }))
    return send(res, 404, { error: 'not found' }), true
  }
}
