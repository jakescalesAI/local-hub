// The TV's own browser (BrowserActivity in the Fire TV app): the page runs on the TV, at the TV's full quality and frame
// rate, and a computer's Browser tab drives it. Nothing of the page passes through here but what a computer that is
// watching asks for: small pictures of it, so you can see where you are clicking.
//
//   TV:
//   GET  /api/tv/web/next?after=n&wait=25  -> { seq, cmds: [...], watch } commands newer than n (204 with none in time)
//   POST /api/tv/web/state { open, url, title, canBack, canForward, loading, w, h }  where the TV's browser is
//   POST /api/tv/web/frame  <image/jpeg>    a picture of it, only while a computer watches (watch: true above)
//   A computer:
//   GET  /api/tv/web/status                 -> { native, open, url, title, canBack, canForward, loading, live }
//   POST /api/tv/web/cmd { type, … }        -> { ok, seq, opened } go | back | forward | reload | close | tap | move | scroll | key | text
//                                              (go when it isn't open asks the TV, by its usual line, to open it)
//   GET  /api/tv/web/frame?after=n          -> image/jpeg (x-frame: n), waiting up to 10 s for a newer one, else 204
import { queueTvCommand } from './tv.mjs'

const MAX_FRAME = 1_500_000
const WAIT_MS = 25_000
const WATCH_MS = 4000      // a computer that asked for a picture this recently is watching
const STALE_MS = 45_000    // a TV browser that hasn't polled for this long has gone
const KEYS = new Set(['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

const num = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi
function webUrl(raw) {
  const s = String(raw || '').trim().slice(0, 2000)
  if (!s) return null
  // Words are a search; a bare name is a site.
  const href = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : /^[^\s/]+\.[a-z]{2,}(\/|:|$)/i.test(s) || /^localhost(:|\/|$)/i.test(s) ? 'https://' + s : 'https://www.google.com/search?q=' + encodeURIComponent(s)
  try {
    const u = new URL(href)
    return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u.href : null
  } catch { return null }
}

/** A computer's command, made safe for the TV; null when it isn't one. Fractions for places on the page (0 to 1). */
export function cleanWebCommand(raw) {
  if (!raw || typeof raw !== 'object') return null
  switch (raw.type) {
    case 'go': { const url = webUrl(raw.url); return url ? { type: 'go', url } : null }
    case 'back': case 'forward': case 'reload': case 'close': return { type: raw.type }
    case 'tap': case 'move': return num(raw.x, 0, 1) && num(raw.y, 0, 1) ? { type: raw.type, x: raw.x, y: raw.y } : null
    case 'scroll': return num(raw.dx, -20000, 20000) && num(raw.dy, -20000, 20000) ? { type: 'scroll', dx: Math.round(raw.dx), dy: Math.round(raw.dy), ...(num(raw.x, 0, 1) && num(raw.y, 0, 1) ? { x: raw.x, y: raw.y } : {}) } : null
    case 'key': return KEYS.has(raw.key) ? { type: 'key', key: raw.key, shift: raw.shift === true } : null
    case 'text': return typeof raw.text === 'string' && raw.text && raw.text.length <= 500 ? { type: 'text', text: raw.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '') } : null
    default: return null
  }
}

export function create() {
  let seq = 0, cmds = [], polledAt = 0, watchedAt = 0, listening = 0
  let state = { open: false }
  let frame = { n: 0, at: 0, jpg: null }
  const waiters = new Set(), frameWaiters = new Set()
  const tvHere = () => Date.now() - polledAt < STALE_MS
  // An open browser always has a request waiting here; one that was killed (an install, a crash) stops asking.
  const live = () => state.open === true && (listening > 0 || Date.now() - polledAt < 3000)

  function push(c) {
    seq += 1
    cmds.push({ seq, at: Date.now(), c })
    cmds = cmds.filter(x => Date.now() - x.at < 15_000).slice(-60)
    for (const w of [...waiters]) w()
    return seq
  }
  const readRaw = (req, max) => new Promise((ok, no) => {
    const parts = []; let n = 0
    req.on('data', d => { n += d.length; if (n > max) { no(Object.assign(new Error('too big'), { code: 413 })); req.destroy() } else parts.push(d) })
    req.on('end', () => ok(Buffer.concat(parts)))
    req.on('error', no)
  })

  async function route(url, req, res, { send, readBody }) {
    const p = url.pathname
    if (!p.startsWith('/api/tv/web/')) return false

    if (p === '/api/tv/web/next' && req.method === 'GET') {
      polledAt = Date.now()
      // A hub that started again while the TV's browser was open: it's open (only an open one asks), and it's asked to
      // say where it is (hello; LocalHub 1.0.25 on the TV).
      const hello = !state.at
      if (hello) state = { open: true }
      // No count yet (a browser just opened): from now. (Number(null) is 0, which would replay the last 15 s, a
      // "close" among them, and the new browser closed itself as it opened.)
      const rawAfter = url.searchParams.get('after')
      const after = rawAfter === null || rawAfter === '' ? NaN : Number(rawAfter)
      const pick = () => {
        const n = Number.isInteger(after) && after >= 0 && after <= seq ? after : seq
        return { seq, cmds: cmds.filter(x => x.seq > n).map(x => x.c), watch: Date.now() - watchedAt < WATCH_MS, ...(hello ? { hello } : {}) }
      }
      let out = pick()
      // A browser just opened starts from now (an old "close" isn't for it). A hub that restarted counts from 0 again:
      // what's waited since the restart is for it, then the count from here.
      if (!Number.isInteger(after) || after > seq) return send(res, 200, { seq, cmds: after > seq ? cmds.map(x => x.c) : [], watch: out.watch, ...(hello ? { hello } : {}) }), true
      if (!out.cmds.length) {
        const wait = Math.min(WAIT_MS, Math.max(0, Number(url.searchParams.get('wait') || 0) * 1000))
        listening += 1
        await new Promise(done => {
          const fin = () => { clearTimeout(t); waiters.delete(fin); done() }
          // The watching flag changing is news too: the TV starts or stops sending pictures.
          const was = out.watch
          const t = setTimeout(fin, wait)
          const tick = setInterval(() => { if ((Date.now() - watchedAt < WATCH_MS) !== was) fin() }, 500)
          const fin2 = () => { clearInterval(tick); fin() }
          waiters.add(fin2)
          res.on('close', fin2)
          setTimeout(() => clearInterval(tick), wait + 50)
        }).finally(() => { listening -= 1 })
        // A request dropped by the TV's end isn't it asking.
        if (res.destroyed) return true
        polledAt = Date.now()
        out = pick()
      }
      return send(res, 200, out), true
    }

    if (p === '/api/tv/web/state' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({})) || {}
      const s = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '')
      polledAt = Date.now()
      state = { open: b.open === true, url: s(b.url, 2000), title: s(b.title, 300), canBack: b.canBack === true, canForward: b.canForward === true, loading: b.loading === true, w: Number(b.w) || 0, h: Number(b.h) || 0, at: Date.now() }
      if (!state.open) frame = { n: frame.n, at: 0, jpg: null }
      return send(res, 200, { ok: true }), true
    }

    if (p === '/api/tv/web/frame' && req.method === 'POST') {
      let jpg
      try { jpg = await readRaw(req, MAX_FRAME) } catch (e) { return send(res, e.code === 413 ? 413 : 400, { error: e.message }), true }
      if (jpg.length < 4 || jpg[0] !== 0xff || jpg[1] !== 0xd8) return send(res, 400, { error: 'a JPEG, please' }), true
      frame = { n: frame.n + 1, at: Date.now(), jpg }
      for (const w of [...frameWaiters]) w()
      return send(res, 200, { ok: true, watch: Date.now() - watchedAt < WATCH_MS }), true
    }
    if (p === '/api/tv/web/frame' && req.method === 'GET') {
      const was = Date.now() - watchedAt < WATCH_MS
      watchedAt = Date.now()
      if (!was) for (const w of [...waiters]) w() // the TV hears at once that someone has started watching
      // No count yet (a browser just opened): from now. (Number(null) is 0, which would replay the last 15 s, a
      // "close" among them, and the new browser closed itself as it opened.)
      const rawAfter = url.searchParams.get('after')
      const after = rawAfter === null || rawAfter === '' ? NaN : Number(rawAfter) || 0
      if (frame.n <= after || !frame.jpg) await new Promise(done => {
        const fin = () => { clearTimeout(t); frameWaiters.delete(fin); done() }
        const t = setTimeout(fin, 10_000)
        frameWaiters.add(fin)
        req.on('close', fin)
      })
      watchedAt = Date.now()
      if (frame.n <= after || !frame.jpg) { res.writeHead(204, { 'cache-control': 'no-store' }); res.end(); return true }
      res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': frame.jpg.length, 'cache-control': 'no-store', 'x-frame': String(frame.n) })
      res.end(frame.jpg)
      return true
    }

    if (p === '/api/tv/web/status' && req.method === 'GET') {
      return send(res, 200, { native: tvHere() || state.at > 0, live: live(), ...state, open: live() }), true
    }

    if (p === '/api/tv/web/cmd' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({})) || {}
      const c = cleanWebCommand(b)
      if (!c) return send(res, 400, { error: 'not a browser command' }), true
      // Not open on the TV: a page to go to opens it there, by the TV's usual line (the LocalHub app opens its browser).
      if (!live()) {
        if (c.type !== 'go') return send(res, 409, { error: 'The browser isn’t open on the TV.' }), true
        queueTvCommand?.({ type: 'open', url: c.url })
        return send(res, 200, { ok: true, opened: true }), true
      }
      return send(res, 200, { ok: true, seq: push(c) }), true
    }
    return send(res, 404, { error: 'no such TV browser route' }), true
  }
  return route
}
