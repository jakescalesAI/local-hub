// The TV's real screen on a computer, in any app, and that computer's keys and clicks sent to it. Both go over the debugging
// connection the TV allowed when LocalHub was put on it (see tv-keys.mjs), and only while somebody is watching.
//   GET  /api/tv/screen         -> application/octet-stream, packets [u8 kind][u32 length][payload] until closed:
//                                  1 a piece of H.264 video (one NAL unit, with its start code), 2 JSON { awake, app } when it changes,
//                                  3 the video starts over. A 503 with the reason when the TV can't be reached
//   POST /api/tv/screen/input { events: [{ key } | { tap: [x, y] } | { text }] }   x, y from 0 to 1; key is a name in KEYS or "home"
// What a video app protects (Netflix's, Disney+'s own picture while it plays) is black in here: Android leaves it out.
import { spawn, execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { hubConfig } from './config.mjs'
import { isPrivate } from './tv-keys.mjs'

export const KEYS = { left: 21, right: 22, up: 19, down: 20, enter: 23, back: 4, menu: 82, rew: 89, ff: 90, ai: 85, del: 67, submit: 66, volup: 24, voldown: 25, mute: 164 }
/** One event from the page as the TV's helper reads it, or '' for anything else. */
export function eventLine(e) {
  if (!e || typeof e !== 'object') return ''
  if (e.key === 'home') return 'h'
  if (Object.hasOwn(KEYS, e.key ?? '')) return `k ${KEYS[e.key]}`
  if (Array.isArray(e.tap) && e.tap.length === 2 && e.tap.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) return `t ${e.tap.map(v => v.toFixed(4)).join(' ')}`
  const text = typeof e.text === 'string' && e.text.length <= 200 ? e.text.replace(/[\u0000-\u001f\u007f]/g, '') : ''
  return text ? `x ${Buffer.from(text).toString('base64')}` : ''
}
/** Cuts a stream into NAL units. A unit ends where the next begins, or after a quiet moment (flush): a still screen sends nothing more. */
export function nalCutter(out) {
  let buf = Buffer.alloc(0)
  const start = (b, from) => { const i = b.indexOf('\u0000\u0000\u0001', from, 'latin1'); return i > 0 && b[i - 1] === 0 ? i - 1 : i }
  return {
    push(chunk) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      for (let i; (i = start(buf, 4)) > 0;) { out(buf.subarray(0, i)); buf = buf.subarray(i) }
    },
    flush() { if (buf.length > 4) { out(buf); buf = Buffer.alloc(0) } },
    get pending() { return buf.length },
  }
}
export const nalType = n => n[n[2] === 1 ? 3 : 4] & 31

// The TV's encoder doesn't say that it never sends pictures out of order, so a computer's decoder holds several back in
// case one comes. Holding them makes the view lag behind, and when the screen goes still and nothing more comes, the last
// one never shows. lowDelaySps adds that promise to the stream's header: the
// sequence header (SPS) gets the VUI's bitstream_restriction with max_num_reorder_frames 0, or has its own set to 0.
class Bits {
  constructor(b) { this.b = b; this.i = 0 }
  u(n) { let v = 0; for (; n > 0; n--) { if (this.i >= this.b.length * 8) throw new Error('short'); v = v * 2 + ((this.b[this.i >> 3] >> (7 - (this.i & 7))) & 1); this.i++ } return v }
  ue() { let z = 0; while (!this.u(1)) if (++z > 31) throw new Error('bad'); return 2 ** z - 1 + this.u(z) }
  se() { const k = this.ue(); return k & 1 ? (k + 1) / 2 : -k / 2 }
}
const unescapeRbsp = b => { const o = []; let z = 0; for (const x of b) { if (z >= 2 && x === 3) { z = 0; continue } o.push(x); z = x === 0 ? z + 1 : 0 } return o }
const escapeRbsp = b => { const o = []; let z = 0; for (const x of b) { if (z >= 2 && x <= 3) { o.push(3); z = 0 } o.push(x); z = x === 0 ? z + 1 : 0 } return o }
export function lowDelaySps(nal) {
  try {
    const h = nal[2] === 1 ? 3 : 4
    const rb = unescapeRbsp(nal.subarray(h + 1)), r = new Bits(rb)
    const profile = r.u(8); r.u(16); r.ue()
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
      const chroma = r.ue(); if (chroma === 3) r.u(1)
      r.ue(); r.ue(); r.u(1)
      if (r.u(1)) for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) if (r.u(1)) { let last = 8, next = 8; for (let j = 0; j < (i < 6 ? 16 : 64); j++) { if (next) next = (last + r.se() + 256) % 256; last = next || last } }
    }
    r.ue()
    const poc = r.ue()
    if (poc === 0) r.ue(); else if (poc === 1) { r.u(1); r.se(); r.se(); for (let n = r.ue(); n > 0; n--) r.se() }
    const refs = r.ue(); r.u(1); r.ue(); r.ue()
    if (!r.u(1)) r.u(1)
    r.u(1)
    if (r.u(1)) { r.ue(); r.ue(); r.ue(); r.ue() }
    let at = r.i, given = null
    const hasVui = r.u(1)
    if (hasVui) {
      if (r.u(1) && r.u(8) === 255) r.u(32)
      if (r.u(1)) r.u(1)
      if (r.u(1)) { r.u(4); if (r.u(1)) r.u(24) }
      if (r.u(1)) { r.ue(); r.ue() }
      if (r.u(1)) { r.u(32); r.u(32); r.u(1) }
      const hrd = () => { const n = r.ue(); r.u(8); for (let i = 0; i <= n; i++) { r.ue(); r.ue(); r.u(1) } r.u(20) }
      const nalHrd = r.u(1); if (nalHrd) hrd()
      const vclHrd = r.u(1); if (vclHrd) hrd()
      if (nalHrd || vclHrd) r.u(1)
      r.u(1)
      at = r.i
      // Already there (the TV's says it may hold one back, though it never does): kept, but with none held back.
      if (r.u(1)) { const f = [r.u(1), r.ue(), r.ue(), r.ue(), r.ue()], reorder = r.ue(), buf = r.ue(); if (reorder === 0) return nal; given = [...f, buf] }
    }
    // The bits up to there as they were, then what's new, then the end.
    const out = [], put = (n, v) => { for (let k = n - 1; k >= 0; k--) out.push(Math.floor(v / 2 ** k) & 1) }, ue = v => { const n = Math.floor(Math.log2(v + 1)); put(n, 0); put(n + 1, v + 1) }
    for (let i = 0; i < at; i++) out.push((rb[i >> 3] >> (7 - (i & 7))) & 1)
    if (!hasVui) { put(1, 1); put(8, 0) } // VUI: nothing in it but what follows
    const [mvOut, perPic, perMb, mvH, mvV, decBuf] = given || [1, 2, 1, 16, 16, Math.max(1, refs)]
    put(1, 1); put(1, mvOut); ue(perPic); ue(perMb); ue(mvH); ue(mvV); ue(0); ue(decBuf)
    put(1, 1); while (out.length % 8) out.push(0)
    const bytes = []; for (let i = 0; i < out.length; i += 8) bytes.push(out.slice(i, i + 8).reduce((v, b) => v * 2 + b, 0))
    return Buffer.concat([nal.subarray(0, h + 1), Buffer.from(escapeRbsp(bytes))])
  } catch { return nal }
}
const packet = (kind, body) => { const h = Buffer.alloc(5); h[0] = kind; h.writeUInt32BE(body.length, 1); return Buffer.concat([h, body]) }
const MAX_HELD = 8 * 2 ** 20
// How long the TV's video goes quiet before the last picture is taken as whole. A picture only ends where the next
// begins, so a still screen's last one is sent after a quiet moment; but a big picture can pause on its way over Wi-Fi,
// and sent in two halves both are broken, and every picture after builds on the damage (half-drawn, smeared pages on
// the laptop until the next whole picture). Small pictures go after 60 ms; big ones are given longer.
export const quietFor = pending => (pending > 48 * 1024 ? 350 : pending > 8 * 1024 ? 150 : 60)

export function create({ here }) {
  const adbPath = () => hubConfig().tv?.adb || 'adb'
  const host = () => { try { const h = JSON.parse(fs.readFileSync(path.join(here, 'data', 'tv-keys.json'), 'utf8')).host; return isPrivate(h) ? h : '' } catch { return '' } }
  const adb = (args, timeout = 8000) => new Promise((ok, no) => execFile(adbPath(), args, { windowsHide: true, timeout }, (e, out) => (e ? no(new Error(e.code === 'ENOENT' ? 'adb isn’t on this computer.' : 'The TV isn’t answering on the network.')) : ok(String(out)))))
  const viewers = new Set()
  let video = null, hands = null, held = [], heldSize = 0, state = null, stopT = 0, starting = null
  const tell = p => { for (const v of viewers) if (v.writableLength < MAX_HELD) v.write(p); else v.destroy() }
  function startVideo() {
    if (video || !viewers.size) return
    const me = video = spawn(adbPath(), ['-s', `${host()}:5555`, 'exec-out', 'screenrecord --output-format=h264 --size 1280x720 --bit-rate 5000000 -'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const begun = Date.now()
    let t = 0
    held = []
    heldSize = 0
    tell(packet(3, Buffer.alloc(0)))
    const cut = nalCutter(n => {
      const type = nalType(n)
      if (type === 7) n = lowDelaySps(n)
      const p = packet(1, n)
      // Someone who joins later gets everything since the last whole picture.
      if (type === 5) { held = held.filter(x => x.head); heldSize = 0 }
      if (type === 7) { held = []; heldSize = 0 }
      held.push({ p, head: type === 7 || type === 8 })
      heldSize += p.length
      tell(p)
    })
    me.stdout.on('data', d => { if (me !== video) return; cut.push(d); clearTimeout(t); t = setTimeout(() => me === video && cut.flush(), quietFor(cut.pending)); if (heldSize > 4 * MAX_HELD) me.kill() })
    me.on('error', () => {})
    // It stops by itself after three minutes (Android's limit): another follows on.
    me.on('close', () => { clearTimeout(t); if (video === me) { video = null; if (viewers.size) setTimeout(startVideo, Date.now() - begun < 2000 ? 2500 : 0) } })
  }
  let handsUntil = 0
  function startHands() {
    if (hands || (!viewers.size && Date.now() > handsUntil)) return
    const me = hands = spawn(adbPath(), ['-s', `${host()}:5555`, 'shell', '-T', 'CLASSPATH=$(pm path local.hub.tv | cut -d: -f2) exec app_process /system/bin --nice-name=localhub.screen local.hub.tv.ScreenInput'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let rest = ''
    me.stdin.on('error', () => {})
    me.stdout.on('data', d => {
      const l = (rest + d).split('\n')
      rest = l.pop()
      for (const x of l) {
        const m = /^s ([01]) ([\w.]*)/.exec(x.trim())
        if (!m || me !== hands) continue
        state = { awake: m[1] === '1', app: m[2] }
        tell(packet(2, Buffer.from(JSON.stringify(state))))
      }
    })
    me.on('error', () => {})
    me.on('close', () => { if (hands === me) { hands = null; state = null; if (viewers.size || Date.now() < handsUntil) setTimeout(startHands, 2500) } })
  }
  function stop() {
    if (viewers.size) return
    // A remote in use keeps its hands on the TV, without the picture.
    if (Date.now() < handsUntil) { clearTimeout(stopT); stopT = setTimeout(stop, handsUntil - Date.now() + 200); return }
    const h = host(), v = video, a = hands
    video = hands = state = null
    held = []
    v?.kill()
    a?.stdin.end()
    a?.kill()
    // The TV's end doesn't notice until it next has something to send.
    if (h) adb(['-s', `${h}:5555`, 'shell', 'pkill -2 -f output-format=h264; true']).catch(() => {})
  }
  async function begin() {
    if (!host()) throw new Error('The TV hasn’t talked to this hub yet. Open LocalHub on it.')
    await adb(['connect', `${host()}:5555`])
    if ((await adb(['-s', `${host()}:5555`, 'get-state'])).trim() !== 'device') throw new Error('The TV hasn’t allowed this computer.')
  }
  return async function route(url, req, res, { send, readBody }) {
    const p = url.pathname
    if (p !== '/api/tv/screen' && p !== '/api/tv/screen/input') return false
    if (p === '/api/tv/screen' && req.method === 'GET') {
      try { await (starting ??= begin().finally(() => { starting = null })) } catch (e) { return send(res, 503, { error: e.message }), true }
      if (res.destroyed) return true
      clearTimeout(stopT)
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
      res.socket?.setNoDelay(true)
      res.write(packet(3, Buffer.alloc(0)))
      if (state) res.write(packet(2, Buffer.from(JSON.stringify(state))))
      for (const x of held) res.write(x.p)
      viewers.add(res)
      res.on('error', () => {})
      res.on('close', () => { viewers.delete(res); clearTimeout(stopT); if (!viewers.size) stopT = setTimeout(stop, 2000) })
      startVideo()
      startHands()
      return true
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }), true
    const b = await readBody(req).catch(() => ({})) || {}
    const lines = (Array.isArray(b.events) ? b.events.slice(0, 50) : []).map(eventLine).filter(Boolean)
    if (!lines.length && b.remote !== true) return send(res, 400, { error: 'events is a list of { key }, { tap } or { text }' }), true
    // The remote, without its screen open: its hands are started for it, and stay two minutes after the last press.
    if (b.remote === true) {
      handsUntil = Date.now() + 120_000
      if (!viewers.size) { clearTimeout(stopT); stopT = setTimeout(stop, 120_500) }
      if (!hands?.stdin.writable) { try { await (starting ??= begin().finally(() => { starting = null })); startHands() } catch (e) { return send(res, 503, { error: 'The TV isn’t answering.' }), true } }
    }
    if (!hands?.stdin.writable) return send(res, 409, { error: 'Open the TV’s screen first.' }), true
    if (lines.length) hands.stdin.write(`${lines.join('\n')}\n`)
    return send(res, 200, { ok: true, app: state?.app || '' }), true
  }
}
