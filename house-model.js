// The House tab's model of the home: walls, rooms and furniture read from the scans, then drawn the same clean way every
// time (white walls with dark tops, wood or tiled floors, plain furniture, on a white base), whatever the scans looked like.
//
//   analyse(THREE, meshes, keep) -> model    reads a model from scan meshes (already in metres, up being up, lined up)
//   build(THREE, model)          -> Group    draws it
//
// A model is plain JSON, kept in the plan (house.mjs checks it) and edited by the page and by the Assistant:
//   { v: 1, angle, floor, height,                     the walls' main direction (radians), floor level and wall height (m)
//     grid: { x0, z0, cell, w, h, rle },              which room each cell of the floor is in (0 = outside), in the model's frame
//     walls:   [{ id, a: [u, v], b: [u, v] }],        straight walls, 12 cm thick, in the model's frame
//     rooms:   [{ id, name, floor, at: [u, v], area }],   floor: wood | tile | stone | carpet | concrete
//     objects: [{ id, kind, at: [u, v], size: [w, d, h], turn }] }   kind: one of KINDS
// The model's frame (u, v) is the world turned so the walls run along the axes: world x = u·cos a − v·sin a, z = u·sin a + v·cos a.

export const KINDS = ['sofa', 'sectional', 'armchair', 'bed', 'table', 'coffeetable', 'desk', 'chair', 'stool', 'counter', 'stove', 'sink', 'fridge', 'cabinet', 'dresser', 'nightstand', 'shelf', 'tv', 'monitor', 'speaker', 'toilet', 'bath', 'shower', 'basin', 'washer', 'dryer', 'plant', 'lamp', 'rug', 'stairs', 'box']
export const FLOORS = ['wood', 'tile', 'stone', 'carpet', 'concrete']

const CELL = 0.05 // the grid the scan is read on, in metres
const ROOM_CELL = 0.1 // the grid rooms are kept on

// ---------- reading a model from scans ----------
export function analyse(THREE, meshes, old = null) {
  const tris = triangles(THREE, meshes)
  if (tris.n < 50) throw new Error('The scan has too little in it to read walls from.')
  const { floor, height } = levels(tris)
  const angle = mainAngle(tris, floor)
  const c = Math.cos(angle), s = Math.sin(angle)
  const U = (x, z) => x * c + z * s, V = (x, z) => -x * s + z * c

  // Everything on a 5 cm grid, in the model's frame.
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
  for (let i = 0; i < tris.n; i++) { const u = U(tris.cx[i], tris.cz[i]), v = V(tris.cx[i], tris.cz[i]); if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v }
  u0 -= 0.3; v0 -= 0.3; u1 += 0.3; v1 += 0.3
  const W = Math.ceil((u1 - u0) / CELL), H = Math.ceil((v1 - v0) / CELL)
  if (W * H > 4e6) throw new Error('The scans cover too big an area to read: line them up first.')
  const wallU = new Float32Array(W * H), wallV = new Float32Array(W * H), floorA = new Float32Array(W * H), topA = new Float32Array(W * H), topY = new Float32Array(W * H)
  for (let i = 0; i < tris.n; i++) {
    const y = tris.cy[i] - floor, a = tris.area[i], ny = tris.ny[i]
    const gu = Math.floor((U(tris.cx[i], tris.cz[i]) - u0) / CELL), gv = Math.floor((V(tris.cx[i], tris.cz[i]) - v0) / CELL)
    if (gu < 0 || gv < 0 || gu >= W || gv >= H) continue
    const k = gv * W + gu
    if (Math.abs(ny) < 0.25 && y > 0.9 && y < Math.min(2.1, height - 0.15)) {
      // A wall: its face points across it. Which way it runs decides which list it is in.
      const nu = U(tris.nx[i], tris.nz[i]), nv = V(tris.nx[i], tris.nz[i])
      if (Math.abs(nv) > Math.abs(nu)) wallU[k] += a; else wallV[k] += a // runs along u / along v
    } else if (ny > 0.8 && Math.abs(y) < 0.12) floorA[k] += a
    else if (ny > 0.7 && y > 0.18 && y < 2.0) { topA[k] += a; if (y > topY[k]) topY[k] = y }
  }
  const wallsRaw = [...runs(wallU, W, H, 'u', u0, v0), ...runs(wallV, W, H, 'v', u0, v0)]
  const found = snap(wallsRaw).map(w => ({ a: w.a.map(r2), b: w.b.map(r2) }))
  const { grid, rooms, walls } = findRooms(found, floorA, topA, W, H, u0, v0, old, angle)
  const objects = findObjects(topA, topY, wallU, wallV, W, H, u0, v0)
  // Drawn walls are one height for every home, like a model cut open; the measured height is kept for reference.
  return { v: 1, angle: r3(angle), floor: r3(floor), height: 2.4, measured: r2(height), grid, walls, rooms, objects, ...(old?.style ? { style: old.style } : {}) }
}

const r2 = n => Math.round(n * 100) / 100, r3 = n => Math.round(n * 1000) / 1000

function triangles(THREE, meshes) {
  let total = 0
  for (const o of meshes) total += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3
  const T = { n: 0, cx: new Float32Array(total), cy: new Float32Array(total), cz: new Float32Array(total), nx: new Float32Array(total), ny: new Float32Array(total), nz: new Float32Array(total), area: new Float32Array(total) }
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3()
  for (const o of meshes) {
    o.updateMatrixWorld(true)
    const pos = o.geometry.attributes.position, idx = o.geometry.index, m = o.matrixWorld
    const count = idx ? idx.count : pos.count
    for (let t = 0; t < count; t += 3) {
      const i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t + 1) : t + 1, i2 = idx ? idx.getX(t + 2) : t + 2
      a.fromBufferAttribute(pos, i0).applyMatrix4(m); b.fromBufferAttribute(pos, i1).applyMatrix4(m); c.fromBufferAttribute(pos, i2).applyMatrix4(m)
      e1.subVectors(b, a); e2.subVectors(c, a); e1.cross(e2)
      const len = e1.length()
      if (!(len > 1e-9)) continue
      const n = T.n++
      T.area[n] = len / 2
      T.nx[n] = e1.x / len; T.ny[n] = e1.y / len; T.nz[n] = e1.z / len
      T.cx[n] = (a.x + b.x + c.x) / 3; T.cy[n] = (a.y + b.y + c.y) / 3; T.cz[n] = (a.z + b.z + c.z) / 3
    }
  }
  // A scan's faces don't agree on which way they point: a floor is a floor whichever side faces up.
  return T
}

// The floor is the biggest flat area facing up (or down: scans flip faces); the ceiling the biggest flat area well above it.
function levels(T) {
  const bins = new Map(), add = (y, a) => { const k = Math.round(y / 0.02); bins.set(k, (bins.get(k) || 0) + a) }
  let lo = Infinity
  for (let i = 0; i < T.n; i++) if (Math.abs(T.ny[i]) > 0.9) { add(T.cy[i], T.area[i]); if (T.cy[i] < lo) lo = T.cy[i] }
  // Floor: the most up-facing area in the lowest 1.2 m of the scan (so a big table top can't win).
  let best = 0, floor = lo
  for (const [k, a] of bins) { const y = k * 0.02; if (y < lo + 1.2) { const s = a + (bins.get(k - 1) || 0) + (bins.get(k + 1) || 0); if (s > best) { best = s; floor = y } } }
  let cbest = 0, ceil = floor + 2.5
  for (const [k, a] of bins) { const y = k * 0.02; if (y > floor + 2.0 && y < floor + 4.0 && a > cbest) { cbest = a; ceil = y } }
  const height = cbest > best * 0.15 ? Math.min(3.4, Math.max(2.2, ceil - floor)) : 2.5
  return { floor, height }
}

// The walls' main direction: most walls in a home are at right angles, so their directions are averaged four times round.
function mainAngle(T, floor) {
  let cs = 0, sn = 0
  for (let i = 0; i < T.n; i++) {
    if (Math.abs(T.ny[i]) > 0.25) continue
    const y = T.cy[i] - floor
    if (y < 0.9 || y > 2.1) continue
    const th = Math.atan2(T.nz[i], T.nx[i]) * 4
    cs += Math.cos(th) * T.area[i]; sn += Math.sin(th) * T.area[i]
  }
  return Math.atan2(sn, cs) / 4
}

// Walls along one axis: rows of the grid with enough wall in them, as runs at least 40 cm long with gaps of up to 30 cm
// closed, then runs on rows close together (the two faces of one wall) merged into one wall at their middle.
function runs(A, W, H, along, u0, v0) {
  const MIN = 0.012 // m² of wall face in a 5 cm cell for it to count (a fully seen wall gives about 0.06)
  const lines = along === 'u' ? H : W, len = along === 'u' ? W : H
  const at = (line, i) => (along === 'u' ? A[line * W + i] : A[i * W + line])
  const segs = []
  for (let line = 0; line < lines; line++) {
    let start = -1, last = -1
    for (let i = 0; i <= len; i++) {
      // A cell counts if it or a neighbouring row has wall in it: walls seen at an angle smear over two rows.
      const on = i < len && (at(line, i) + (line > 0 ? at(line - 1, i) : 0) + (line < lines - 1 ? at(line + 1, i) : 0)) * 0.6 > MIN
      if (on) { if (start < 0) start = i; last = i }
      else if (start >= 0 && (i === len || i - last > 6)) {
        if ((last - start + 1) * CELL >= 0.4) segs.push({ line, from: start, to: last + 1, w: 0 })
        start = -1
      }
    }
  }
  // Merge runs on rows within 25 cm whose spans overlap.
  segs.sort((a, b) => a.line - b.line)
  const groups = []
  for (const s of segs) {
    const g = groups.find(g => s.line - g.lastLine <= 5 && s.from < g.to + 6 && s.to > g.from - 6)
    if (g) { g.from = Math.min(g.from, s.from); g.to = Math.max(g.to, s.to); g.sum += s.line * (s.to - s.from); g.wt += s.to - s.from; g.lastLine = s.line }
    else groups.push({ from: s.from, to: s.to, sum: s.line * (s.to - s.from), wt: s.to - s.from, lastLine: s.line })
  }
  return groups.filter(g => (g.to - g.from) * CELL >= 0.5).map(g => {
    const line = (g.sum / g.wt + 0.5) * CELL
    return along === 'u'
      ? { dir: 'u', a: [u0 + g.from * CELL, v0 + line], b: [u0 + g.to * CELL, v0 + line] }
      : { dir: 'v', a: [u0 + line, v0 + g.from * CELL], b: [u0 + line, v0 + g.to * CELL] }
  })
}

// Wall ends within 40 cm of a wall across them are taken to meet it, so corners close.
function snap(walls) {
  const R = 0.4
  for (const w of walls) {
    for (const end of ['a', 'b']) {
      const p = w[end]
      let best = null, bd = R
      for (const o of walls) {
        if (o.dir === w.dir) continue
        if (w.dir === 'u') { // o runs along v at u = o.a[0], from o.a[1] to o.b[1]
          const d = Math.abs(o.a[0] - p[0])
          if (d < bd && p[1] > o.a[1] - R && p[1] < o.b[1] + R) { bd = d; best = o }
        } else {
          const d = Math.abs(o.a[1] - p[1])
          if (d < bd && p[0] > o.a[0] - R && p[0] < o.b[0] + R) { bd = d; best = o }
        }
      }
      if (!best) continue
      if (w.dir === 'u') { p[0] = best.a[0]; if (best.a[1] > p[1]) best.a[1] = p[1]; if (best.b[1] < p[1]) best.b[1] = p[1] }
      else { p[1] = best.a[1]; if (best.a[0] > p[0]) best.a[0] = p[0]; if (best.b[0] < p[0]) best.b[0] = p[0] }
    }
  }
  // Two walls on the same line that now overlap are one.
  const out = []
  for (const w of walls.sort((x, y) => (x.dir === 'u' ? x.a[1] - y.a[1] : x.a[0] - y.a[0]))) {
    const k = w.dir === 'u' ? 1 : 0, j = 1 - k
    const o = out.find(o => o.dir === w.dir && Math.abs(o.a[k] - w.a[k]) < 0.15 && w.a[j] <= o.b[j] + 0.1 && w.b[j] >= o.a[j] - 0.1)
    if (o) { o.a[j] = Math.min(o.a[j], w.a[j]); o.b[j] = Math.max(o.b[j], w.b[j]) } else out.push(w)
  }
  return out
}

// Rooms: the floor the scan saw (and what stands on it), split by the walls. Doors are gaps in walls, so rooms are first
// found as the places at least 45 cm from any wall or edge (a door is narrower than twice that), then grown back out.
function findRooms(walls, floorA, topA, W, H, u0, v0, old, angle) {
  walls = walls.slice()
  const k = ROOM_CELL / CELL, w = Math.ceil(W / k), h = Math.ceil(H / k)
  const seen = new Uint8Array(w * h)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (floorA[y * W + x] > 0 || topA[y * W + x] > 0) seen[Math.floor(y / k) * w + Math.floor(x / k)] = 1
  // Close small holes in what was seen (twice grown, twice shrunk), then keep only cells mostly surrounded by floor.
  let inside = close(seen, w, h, 3)
  const block = new Uint8Array(w * h)
  for (const wl of walls) {
    const [a, b] = [wl.a, wl.b].map(p => [(p[0] - u0) / ROOM_CELL, (p[1] - v0) / ROOM_CELL])
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2) + 1
    for (let i = 0; i <= n; i++) {
      const x = Math.floor(a[0] + (b[0] - a[0]) * i / n), y = Math.floor(a[1] + (b[1] - a[1]) * i / n)
      if (x >= 0 && y >= 0 && x < w && y < h) block[y * w + x] = 1
    }
  }
  const free = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) free[i] = inside[i] && !block[i] ? 1 : 0
  // Distance (in cells, 4-way) from anything not free.
  const dist = new Int32Array(w * h).fill(-1), q = []
  for (let i = 0; i < w * h; i++) if (!free[i]) { dist[i] = 0; q.push(i) }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && dist[y * w + x] < 0) { dist[y * w + x] = 0; q.push(y * w + x) }
  for (let qi = 0; qi < q.length; qi++) {
    const i = q[qi], x = i % w, y = (i - x) / w
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && dist[j] < 0) { dist[j] = dist[i] + 1; q.push(j) }
  }
  const CORE = Math.round(0.45 / ROOM_CELL)
  const label = new Int32Array(w * h)
  let n = 0
  const sizes = [0]
  for (let i = 0; i < w * h; i++) {
    if (label[i] || dist[i] < CORE) continue
    n++; sizes.push(0)
    const st = [i]; label[i] = n
    while (st.length) {
      const c = st.pop(), x = c % w, y = (c - x) / w
      sizes[n]++
      for (const j of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, y > 0 ? c - w : -1, y < h - 1 ? c + w : -1]) if (j >= 0 && !label[j] && dist[j] >= CORE) { label[j] = n; st.push(j) }
    }
  }
  // Cores under about 0.6 m² are corners of a bigger room or furniture gaps, not rooms.
  const keepCore = sizes.map(s => s * ROOM_CELL * ROOM_CELL >= 0.6)
  for (let i = 0; i < w * h; i++) if (label[i] && !keepCore[label[i]]) label[i] = 0
  // Grow each room back out over the free floor, all at once, so each cell goes to the nearest.
  const g = []
  for (let i = 0; i < w * h; i++) if (label[i]) g.push(i)
  for (let qi = 0; qi < g.length; qi++) {
    const c = g[qi], x = c % w, y = (c - x) / w
    for (const j of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, y > 0 ? c - w : -1, y < h - 1 ? c + w : -1]) if (j >= 0 && !label[j] && (free[j] || block[j] && inside[j])) { label[j] = label[c]; g.push(j) }
  }
  // Wall pieces with the same room on both sides (or outside on both) are tall furniture or noise, not walls.
  const L = (u, v) => { const x = Math.floor((u - u0) / ROOM_CELL), y = Math.floor((v - v0) / ROOM_CELL); return x >= 0 && y >= 0 && x < w && y < h ? label[y * w + x] : 0 }
  walls = walls.filter(wl => {
    const len = Math.hypot(wl.b[0] - wl.a[0], wl.b[1] - wl.a[1])
    if (len >= 2.5) return true
    const alongU = Math.abs(wl.b[0] - wl.a[0]) > Math.abs(wl.b[1] - wl.a[1])
    let same = 0, n = 0
    for (let t = 0.1; t < 0.95; t += 0.1) {
      const u = wl.a[0] + (wl.b[0] - wl.a[0]) * t, v = wl.a[1] + (wl.b[1] - wl.a[1]) * t
      const s1 = alongU ? L(u, v - 0.3) : L(u - 0.3, v), s2 = alongU ? L(u, v + 0.3) : L(u + 0.3, v)
      n++; if (s1 === s2) same++
    }
    return len >= 0.9 && same / n < 0.7
  })
  // Rooms from the walls: the walls' lines cut the floor into rectangles; two rectangles side by side are one room when
  // the line between them is mostly open (no wall, or a wide opening), and two rooms when a wall covers most of it, so a
  // doorway keeps rooms apart. Rectangles mostly outside what was seen are outside.
  const cuts = (vals, max) => [...new Set([0, max, ...vals.map(v => Math.max(0, Math.min(max, Math.round(v))))])].sort((p, q) => p - q)
  const vWalls = walls.filter(wl => Math.abs(wl.b[0] - wl.a[0]) < Math.abs(wl.b[1] - wl.a[1])), uWalls = walls.filter(wl => !vWalls.includes(wl))
  const xs = cuts(vWalls.map(wl => (wl.a[0] - u0) / ROOM_CELL), w), zs = cuts(uWalls.map(wl => (wl.a[1] - v0) / ROOM_CELL), h)
  const nx = xs.length - 1, nz = zs.length - 1, P = new Int32Array(nx * nz).fill(-1), size = new Float64Array(nx * nz)
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    let n = 0, seen = 0
    for (let y = zs[j]; y < zs[j + 1]; y++) for (let x = xs[i]; x < xs[i + 1]; x++) { n++; if (inside[y * w + x]) seen++ }
    if (n && seen >= n * 0.45) { P[j * nx + i] = j * nx + i; size[j * nx + i] = n * ROOM_CELL * ROOM_CELL }
  }
  const find = c => { while (P[c] !== c) { P[c] = P[P[c]]; c = P[c] } return c }
  const join = (p, q) => { p = find(p); q = find(q); if (p !== q) { P[q] = p; size[p] += size[q] } }
  // How much of a line (at fixed coordinate `at`, from lo to hi) has a wall on it.
  const covered = (list, k, at, lo, hi) => {
    const j = 1 - k, spans = []
    for (const wl of list) if (Math.abs(wl.a[k] - at) < 0.13) { const p = Math.max(lo, Math.min(wl.a[j], wl.b[j])), q = Math.min(hi, Math.max(wl.a[j], wl.b[j])); if (q > p) spans.push([p, q]) }
    spans.sort((p, q) => p[0] - q[0])
    let sum = 0, end = lo
    for (const [p, q] of spans) { if (q > end) { sum += q - Math.max(p, end); end = q } }
    return sum / Math.max(1e-6, hi - lo)
  }
  const edges = []
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const c = j * nx + i
    if (P[c] < 0) continue
    if (i + 1 < nx && P[c + 1] >= 0) edges.push([c, c + 1, covered(vWalls, 0, u0 + xs[i + 1] * ROOM_CELL, v0 + zs[j] * ROOM_CELL, v0 + zs[j + 1] * ROOM_CELL), (zs[j + 1] - zs[j]) * ROOM_CELL])
    if (j + 1 < nz && P[c + nx] >= 0) edges.push([c, c + nx, covered(uWalls, 1, v0 + zs[j + 1] * ROOM_CELL, u0 + xs[i] * ROOM_CELL, u0 + xs[i + 1] * ROOM_CELL), (xs[i + 1] - xs[i]) * ROOM_CELL])
  }
  for (const [p, q, cov] of edges) if (cov < 0.4) join(p, q)
  // A piece under 2 m² on its own is a nook of the room it opens most onto.
  for (let pass = 0; pass < 3; pass++) {
    const open = new Map()
    for (const [p, q, cov, len] of edges) {
      const rp = find(p), rq = find(q)
      if (rp === rq) continue
      for (const [x, y] of [[rp, rq], [rq, rp]]) if (size[x] < 2) { const o = (1 - cov) * len; if (!open.has(x) || open.get(x)[1] < o) open.set(x, [y, o]) }
    }
    if (!open.size) break
    for (const [x, [y]] of open) if (find(x) !== find(y)) join(y, x)
  }
  const region = new Map()
  label.fill(0)
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    const c = j * nx + i
    if (P[c] < 0) continue
    const r = find(c)
    if (!region.has(r)) region.set(r, region.size + 1)
    const l = region.get(r)
    for (let y = zs[j]; y < zs[j + 1]; y++) for (let x = xs[i]; x < xs[i + 1]; x++) label[y * w + x] = l
  }
  // The label spot: furthest from the room's own edges.
  dist.fill(-1)
  const dq = []
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = (i - x) / w, l = label[i]
    if (!l || x === 0 || y === 0 || x === w - 1 || y === h - 1 || label[i - 1] !== l || label[i + 1] !== l || label[i - w] !== l || label[i + w] !== l) { dist[i] = 0; dq.push(i) }
  }
  for (let qi = 0; qi < dq.length; qi++) {
    const i = dq[qi], x = i % w, y = (i - x) / w
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && dist[j] < 0) { dist[j] = dist[i] + 1; dq.push(j) }
  }
  // Number the rooms that are left 1..n, biggest first, and describe each.
  const area = new Map(), su = new Map(), sv = new Map()
  for (let i = 0; i < w * h; i++) { const l = label[i]; if (!l) continue; area.set(l, (area.get(l) || 0) + 1); su.set(l, (su.get(l) || 0) + (i % w)); sv.set(l, (sv.get(l) || 0) + Math.floor(i / w)) }
  const order = [...area.keys()].filter(l => area.get(l) * ROOM_CELL ** 2 >= 1).sort((a, b) => area.get(b) - area.get(a)).slice(0, 40)
  const remap = new Map(order.map((l, i) => [l, i + 1]))
  const out = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) out[i] = remap.get(label[i]) || 0
  const rooms = order.map((l, i) => {
    // The label goes at the point of the room furthest from its edges, which is inside it even for an L-shaped room.
    let best = -1, bi = 0
    for (let c = 0; c < w * h; c++) if (out[c] === i + 1 && dist[c] > best) { best = dist[c]; bi = c }
    const at = [r2(u0 + (bi % w + 0.5) * ROOM_CELL), r2(v0 + (Math.floor(bi / w) + 0.5) * ROOM_CELL)]
    return { id: `r${i + 1}`, name: '', floor: 'wood', at, area: Math.round(area.get(l) * ROOM_CELL ** 2 * 10) / 10 }
  })
  // Names and floors from the last model stay with the room now at the same spot.
  if (old?.rooms?.length) {
    const toNew = p => { const x = Math.floor((p[0] - u0) / ROOM_CELL), y = Math.floor((p[1] - v0) / ROOM_CELL); return x >= 0 && y >= 0 && x < w && y < h ? out[y * w + x] : 0 }
    const da = old.angle - angle, dc = Math.cos(da), ds = Math.sin(da)
    for (const r of old.rooms) {
      if (!r.name) continue
      // Old frame to world to new frame: both frames share the world origin, so it is one turn by the difference.
      const p = [r.at[0] * dc - r.at[1] * ds, r.at[0] * ds + r.at[1] * dc]
      const hit = rooms[toNew(p) - 1]
      if (hit && !hit.name) { hit.name = r.name; hit.floor = r.floor || hit.floor }
    }
  }
  // The house's outline is closed: wherever a room meets outside and no wall was seen, there is one.
  const edge = []
  for (let y = 0; y <= h; y++) {
    let start = -1
    for (let x = 0; x <= w; x++) {
      const up = y > 0 && x < w ? out[(y - 1) * w + x] : 0, dn = y < h && x < w ? out[y * w + x] : 0
      const on = x < w && (!up !== !dn)
      if (on && start < 0) start = x
      if (!on && start >= 0) { if (x - start >= 3) edge.push({ a: [u0 + start * ROOM_CELL, v0 + y * ROOM_CELL], b: [u0 + x * ROOM_CELL, v0 + y * ROOM_CELL] }); start = -1 }
    }
  }
  for (let x = 0; x <= w; x++) {
    let start = -1
    for (let y = 0; y <= h; y++) {
      const lf = x > 0 && y < h ? out[y * w + x - 1] : 0, rt = x < w && y < h ? out[y * w + x] : 0
      const on = y < h && (!lf !== !rt)
      if (on && start < 0) start = y
      if (!on && start >= 0) { if (y - start >= 3) edge.push({ a: [u0 + x * ROOM_CELL, v0 + start * ROOM_CELL], b: [u0 + x * ROOM_CELL, v0 + y * ROOM_CELL] }); start = -1 }
    }
  }
  const all = [...walls, ...edge.filter(e => !walls.some(wl => covers(wl, e)))]
    .map((wl, i) => ({ id: `w${i + 1}`, a: wl.a.map(r2), b: wl.b.map(r2) }))
  return { grid: { x0: r3(u0), z0: r3(v0), cell: ROOM_CELL, w, h, rle: rle(out) }, rooms, walls: all }
}
// Whether a seen wall already stands along most of an outline piece (parallel, within 20 cm).
function covers(wl, e) {
  const eu = Math.abs(e.b[0] - e.a[0]) > Math.abs(e.b[1] - e.a[1]), wu = Math.abs(wl.b[0] - wl.a[0]) > Math.abs(wl.b[1] - wl.a[1])
  if (eu !== wu) return false
  const k = eu ? 1 : 0, j = 1 - k
  if (Math.abs(wl.a[k] - e.a[k]) > 0.2) return false
  const lo = Math.max(Math.min(wl.a[j], wl.b[j]), Math.min(e.a[j], e.b[j])), hi = Math.min(Math.max(wl.a[j], wl.b[j]), Math.max(e.a[j], e.b[j]))
  return hi - lo > Math.abs(e.b[j] - e.a[j]) * 0.6
}

function close(m, w, h, n) {
  let a = m
  const step = (src, grow) => {
    const o = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x
      const nb = [src[i], x > 0 ? src[i - 1] : 0, x < w - 1 ? src[i + 1] : 0, y > 0 ? src[i - w] : 0, y < h - 1 ? src[i + w] : 0]
      o[i] = grow ? (nb.some(Boolean) ? 1 : 0) : (nb.every(Boolean) ? 1 : 0)
    }
    return o
  }
  for (let i = 0; i < n; i++) a = step(a, true)
  for (let i = 0; i < n; i++) a = step(a, false)
  return a
}

export function rle(a) {
  const out = []
  for (let i = 0; i < a.length;) { let j = i; while (j < a.length && a[j] === a[i]) j++; out.push(a[i], j - i); i = j }
  return out
}
export function unrle(r, n) {
  const a = new Uint8Array(n)
  let k = 0
  for (let i = 0; i + 1 < r.length && k < n; i += 2) { a.fill(r[i], k, Math.min(n, k + r[i + 1])); k += r[i + 1] }
  return a
}

// Furniture: tops of things between 18 cm and 2 m up, joined into pieces, each a box in the model's frame, named by its
// size and height. A guess the Assistant or the user can change ("that's the desk").
function findObjects(topA, topY, wallU, wallV, W, H, u0, v0) {
  const on = new Uint8Array(W * H)
  // A cell is a top when a third of it is seen as a flat surface; walls themselves are never furniture.
  for (let i = 0; i < W * H; i++) on[i] = topA[i] > CELL * CELL * 0.3 && wallU[i] + wallV[i] < 0.01 ? 1 : 0
  const m = close(on, W, H, 1), seen = new Uint8Array(W * H), out = []
  // Fill in heights for cells the closing added, from a neighbour, so they join the right piece.
  const ht = Float32Array.from(topY)
  for (let i = 0; i < W * H; i++) if (m[i] && !ht[i]) { for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < W * H && topY[j]) { ht[i] = topY[j]; break } }
  for (let i = 0; i < W * H; i++) {
    if (!m[i] || seen[i]) continue
    const st = [i]; seen[i] = 1
    let x0 = W, x1 = 0, y0 = H, y1 = 0, cells = 0
    const hs = []
    while (st.length) {
      const c = st.pop(), x = c % W, y = (c - x) / W
      cells++
      if (topY[c] > 0) hs.push(topY[c])
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
      // Neighbours join only at about the same height: a table beside a sofa is two things.
      for (const j of [x > 0 ? c - 1 : -1, x < W - 1 ? c + 1 : -1, y > 0 ? c - W : -1, y < H - 1 ? c + W : -1]) if (j >= 0 && m[j] && !seen[j] && Math.abs((ht[j] || ht[c]) - (ht[c] || ht[j])) < 0.2) { seen[j] = 1; st.push(j) }
    }
    const a = cells * CELL * CELL
    if (a < 0.1 || hs.length < 4) continue
    hs.sort((p, q) => p - q)
    const h = hs[Math.floor(hs.length * 0.85)]
    const sw = (x1 - x0 + 1) * CELL, sd = (y1 - y0 + 1) * CELL
    if (sw > 3.6 || sd > 3.6 || (sw > 2.6 && sd > 2.6)) continue // a ledge or clutter, not one piece of furniture
    if (a / (sw * sd) < 0.35) continue // a scatter of bits, not a solid top
    const kind = kindOf(sw, sd, h, a)
    // Only what reads clearly as furniture is kept: small or odd pieces are left out rather than drawn as boxes.
    if (!kind) continue
    out.push({ kind, at: [r2(u0 + (x0 + x1 + 1) / 2 * CELL), r2(v0 + (y0 + y1 + 1) / 2 * CELL)], size: [r2(sw), r2(sd), r2(h)], turn: 0, a })
  }
  return out.sort((p, q) => q.a - p.a).slice(0, 60).map((o, i) => ({ id: `o${i + 1}`, kind: o.kind, at: o.at, size: o.size, turn: o.turn }))
}
function kindOf(w, d, h, a) {
  const long = Math.max(w, d), short = Math.min(w, d)
  if (h > 1.45) return long >= 0.6 && long <= 1.0 && short >= 0.55 ? 'fridge' : long > 0.8 && short <= 0.6 ? 'shelf' : ''
  if (h < 0.35 || a < 0.3) return ''
  if (long >= 1.8 && long <= 2.4 && short >= 1.1 && h >= 0.4 && h < 0.8) return 'bed'
  if (long >= 1.4 && long <= 3.4 && short >= 0.7 && short <= 1.15 && h >= 0.6 && h <= 1.0) return 'sofa'
  if (h >= 0.84 && h <= 1.0 && long >= 1.2 && short <= 0.75) return 'counter'
  if (h >= 0.65 && h < 0.82 && a >= 0.6 && long <= 2.6) return long / short > 1.7 && short < 0.8 ? 'desk' : 'table'
  return ''
}

// ---------- drawing it ----------
// One look, always: a warm white base, white walls with dark grey tops, wood floors (tiles in bathrooms), soft shadows,
// furniture in plain white, wood and black.
const COL = { base: 0xf3f1ed, wall: 0xf6f4f0, cap: 0x6f6a65, white: 0xf2efe9, soft: 0xe4ded4, wood: 0xb98a5c, dark: 0x2a2a2e, metal: 0xbfc3c8, plant: 0x4f8a4a, pot: 0xd8d2c8 }

export function build(THREE, M, { night = false } = {}) {
  const g = new THREE.Group()
  g.rotation.y = -M.angle
  g.position.y = M.floor
  g.userData.model = true
  const H = M.height || 2.5, T = 0.12
  const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...o })
  const shade = m => { m.castShadow = true; m.receiveShadow = true; return m }

  // Floors, room by room, and the white base under the whole house.
  const { x0, z0, cell, w, h } = M.grid
  const lab = unrle(M.grid.rle, w * h)
  let bu0 = Infinity, bv0 = Infinity, bu1 = -Infinity, bv1 = -Infinity
  const rects = new Map() // room number -> [[u0, v0, u1, v1]]
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w;) {
      const l = lab[y * w + x]
      let e = x
      while (e < w && lab[y * w + e] === l) e++
      if (l) {
        const r = [x0 + x * cell, z0 + y * cell, x0 + e * cell, z0 + (y + 1) * cell]
        // A row the same as the one under it is the same rectangle, one row taller.
        const list = rects.get(l) || rects.set(l, []).get(l), prev = list.find(p => p[0] === r[0] && p[2] === r[2] && Math.abs(p[3] - r[1]) < 1e-6)
        if (prev) prev[3] = r[3]; else list.push(r)
        bu0 = Math.min(bu0, r[0]); bv0 = Math.min(bv0, r[1]); bu1 = Math.max(bu1, r[2]); bv1 = Math.max(bv1, r[3])
      }
      x = e
    }
  }
  // The house stands on a slab the shape of its rooms, a little wider, like a model on a board.
  const slab = mat(night ? 0x3a3c43 : COL.base, { roughness: 0.95 }), SL = 0.22, pad = 0.14
  for (const list of rects.values()) for (const [a, b, c, d] of list) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(c - a + pad * 2, SL, d - b + pad * 2), slab)
    m.position.set((a + c) / 2, -SL / 2 - 0.002, (b + d) / 2)
    m.receiveShadow = true
    g.add(m)
  }
  M.rooms.forEach((r, i) => {
    const list = rects.get(i + 1)
    if (!list) return
    const pos = [], uv = []
    for (const [a, b, c, d] of list) {
      pos.push(a, 0, b, a, 0, d, c, 0, d, a, 0, b, c, 0, d, c, 0, b)
      // Planks run the other way in every other room, so where one room ends and the next begins reads at a glance.
      if (i % 2) uv.push(b, a, d, a, d, c, b, a, d, c, b, c); else uv.push(a, b, a, d, c, d, a, b, c, d, c, b)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv.map(v => v / 1.6), 2))
    geo.computeVertexNormals()
    const f = new THREE.Mesh(geo, mat(0xffffff, { map: floorTexture(THREE, r.floor || 'wood'), roughness: 0.75 }))
    f.position.y = 0.005
    f.receiveShadow = true
    f.userData.room = r.id
    g.add(f)
  })

  // Walls: white sides, dark top.
  const st = M.style || {}
  const side = mat(st.walls ? new THREE.Color(st.walls).getHex() : COL.wall), cap = mat(st.caps ? new THREE.Color(st.caps).getHex() : COL.cap, { roughness: 0.95 })
  for (const wl of M.walls) {
    const du = wl.b[0] - wl.a[0], dv = wl.b[1] - wl.a[1], L = Math.hypot(du, dv)
    if (L < 0.05) continue
    const box = shade(new THREE.Mesh(new THREE.BoxGeometry(L + T, H, T), [side, side, cap, side, side, side]))
    box.position.set((wl.a[0] + wl.b[0]) / 2, H / 2, (wl.a[1] + wl.b[1]) / 2)
    box.rotation.y = -Math.atan2(dv, du)
    box.userData.wall = wl.id
    g.add(box)
  }

  // Furniture: a box sketch at once, swapped for the real model from the kit when it has loaded.
  for (const o of M.objects || []) {
    const holder = new THREE.Group()
    holder.position.set(o.at[0], 0, o.at[1])
    holder.userData.object = o.id
    const sketch = furniture(THREE, o, mat)
    sketch.rotation.y = -(o.turn || 0) * Math.PI / 2
    sketch.traverse(c => { if (c.isMesh) shade(c) })
    holder.add(sketch)
    g.add(holder)
    kitPiece(THREE, o).then(m => {
      if (!m) return
      m.traverse(c => { if (c.isMesh) shade(c) })
      holder.remove(sketch)
      holder.add(m)
    }).catch(() => {})
  }
  return g
}

// ---------- furniture models (vendor/furniture: Kenney's Furniture Kit, CC0) ----------
// Which model each kind is drawn with; some depend on the measured size.
const KIT = {
  sofa: o => (Math.max(o.size[0], o.size[1]) > 2.4 ? 'loungeSofaLong' : 'loungeSofa'), sectional: 'loungeSofaCorner', armchair: 'loungeChair',
  bed: o => (Math.min(o.size[0], o.size[1]) < 1.25 ? 'bedSingle' : 'bedDouble'),
  table: o => (Math.abs(o.size[0] - o.size[1]) < 0.15 && o.size[0] < 1.4 ? 'tableRound' : 'table'), coffeetable: 'tableCoffee', desk: 'desk',
  chair: 'chair', stool: 'stoolBar', counter: 'kitchenCabinetDrawer', stove: 'kitchenStove', sink: 'kitchenSink', fridge: 'kitchenFridgeLarge',
  cabinet: 'bookcaseClosedDoors', dresser: 'bookcaseClosedWide', nightstand: 'sideTableDrawers', shelf: 'bookcaseOpen',
  tv: 'televisionModern', monitor: 'computerScreen', speaker: 'speaker', toilet: 'toilet', bath: 'bathtub', shower: 'shower', basin: 'bathroomSink',
  washer: 'washer', dryer: 'dryer', plant: 'pottedPlant', lamp: 'lampRoundFloor', rug: 'rugRectangle', stairs: 'stairs', box: 'cardboardBoxClosed',
}
// Things that come in a row: a long counter is several cabinets side by side, not one stretched cabinet.
const ROW = { counter: 0.6, shelf: 0.9, cabinet: 0.9 }
const kitCache = new Map()
let gltf = null
function kitModel(name) {
  if (!kitCache.has(name)) kitCache.set(name, (async () => {
    gltf ||= import('/vendor/three/GLTFLoader.js').then(m => new m.GLTFLoader())
    const scene = (await (await gltf).loadAsync(`/vendor/furniture/${name}.glb`)).scene
    // Softer, matte materials so the kit sits in the same light as the walls.
    scene.traverse(c => { if (c.isMesh) for (const m of [].concat(c.material)) { m.roughness = Math.max(0.6, m.roughness ?? 0.8); m.metalness = Math.min(0.15, m.metalness ?? 0) } })
    return scene
  })())
  return kitCache.get(name)
}
// One piece fitted to its measured box: the model's longer side along the box's longer side, scaled to the footprint
// and height (height kept within a third of the footprint's scale so nothing looks squashed), standing on the floor.
async function kitPiece(THREE, o) {
  const pick = KIT[o.kind]
  if (!pick) return null
  const name = typeof pick === 'function' ? pick(o) : pick
  const src = await kitModel(name)
  let [W, D, H] = o.size
  const turn = o.turn || 0
  const out = new THREE.Group()
  // The kit's models face +z with their width along x. A piece measured longer along v than u is turned a quarter.
  const along = W >= D, long = along ? W : D, deep = along ? D : W
  const step = ROW[o.kind], n = step ? Math.max(1, Math.round(long / step)) : 1
  const box = new THREE.Box3().setFromObject(src), sz = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3())
  if (o.kind === 'tv') { H = Math.min(H, Math.max(0.5, long * 0.62)); }
  for (let i = 0; i < n; i++) {
    const m = src.clone(true)
    const sx = long / n / sz.x, sz2 = deep / sz.z
    let sy = H / sz.y
    const flat = Math.sqrt(sx * sz2)
    if (!['rug', 'stairs'].includes(o.kind)) sy = Math.min(flat * 1.6, Math.max(flat * 0.6, sy))
    m.scale.set(sx, sy, sz2)
    m.position.set(-mid.x * sx + (-long / 2 + (i + 0.5) * long / n), -box.min.y * sy, -mid.z * sz2)
    out.add(m)
  }
  // A TV that isn't on the wall stands on a low unit.
  if (o.kind === 'tv' && deep > 0.2) {
    const unit = (await kitModel('cabinetTelevision')).clone(true), ub = new THREE.Box3().setFromObject(unit), us = ub.getSize(new THREE.Vector3())
    const k = [long * 1.05 / us.x, 0.48 / us.y, deep / us.z]
    unit.scale.set(...k)
    unit.position.set(-ub.getCenter(new THREE.Vector3()).x * k[0], -ub.min.y * k[1], -ub.getCenter(new THREE.Vector3()).z * k[2])
    for (const c of out.children) c.position.y += 0.48
    out.add(unit)
  }
  const wrap = new THREE.Group()
  wrap.add(out)
  out.rotation.y = (along ? 0 : Math.PI / 2)
  wrap.rotation.y = -turn * Math.PI / 2
  return wrap
}

// A box with rounded edges (r in metres): cushions, mattresses, soft things.
function rounded(THREE, w, h, d, r) {
  r = Math.min(r, w / 2 - 0.001, d / 2 - 0.001, h / 2 - 0.001)
  if (r <= 0.004) return new THREE.BoxGeometry(w, h, d)
  const s = new THREE.Shape(), x = -w / 2 + r, y = -d / 2 + r, W = w - 2 * r, D = d - 2 * r
  s.moveTo(x, y - r); s.lineTo(x + W, y - r); s.quadraticCurveTo(x + W + r, y - r, x + W + r, y); s.lineTo(x + W + r, y + D)
  s.quadraticCurveTo(x + W + r, y + D + r, x + W, y + D + r); s.lineTo(x, y + D + r); s.quadraticCurveTo(x - r, y + D + r, x - r, y + D)
  s.lineTo(x - r, y); s.quadraticCurveTo(x - r, y - r, x, y - r)
  const geo = new THREE.ExtrudeGeometry(s, { depth: h - 2 * r, bevelEnabled: true, bevelThickness: r, bevelSize: 0, bevelSegments: 3, curveSegments: 4 })
  geo.rotateX(-Math.PI / 2)
  geo.translate(0, -(h - 2 * r) / 2, 0)
  geo.computeVertexNormals()
  return geo
}

// Each kind of thing, built to its measured size (w along u, d along v, h up), facing +v.
function furniture(THREE, o, mat) {
  const g = new THREE.Group(), [W, D, Hh] = o.size
  const SOFT = new Set([COL.white, COL.soft])
  const box = (w, h, d, x, y, z, color, extra) => { w = Math.max(0.01, w); h = Math.max(0.01, h); d = Math.max(0.01, d); const m = new THREE.Mesh(SOFT.has(color) ? rounded(THREE, w, h, d, 0.05) : new THREE.BoxGeometry(w, h, d), mat(color, extra)); m.position.set(x, y, z); g.add(m); return m }
  const cyl = (r, h, x, y, z, color) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.85, h, 20), mat(color)); m.position.set(x, y, z); g.add(m); return m }
  // The long side is the front for sofas, beds and desks: turn the shape so it is.
  const swap = W < D && ['sofa', 'desk', 'counter', 'shelf', 'tv'].includes(o.kind)
  const w = swap ? D : W, d = swap ? W : D
  if (swap) g.rotation.y = Math.PI / 2
  const inner = new THREE.Group(); g.add(inner)
  const add = m => { inner.add(m); return m }
  const B = (...a) => add(box(...a)), C = (...a) => add(cyl(...a))
  switch (o.kind) {
    case 'sofa': {
      const seat = Math.min(0.45, Hh * 0.55), arm = Math.min(0.18, w * 0.1)
      B(w, seat, d, 0, seat / 2, 0, COL.white)
      B(w, Hh - seat, Math.min(0.22, d * 0.25), 0, seat + (Hh - seat) / 2, -d / 2 + Math.min(0.11, d * 0.125), COL.white)
      B(arm, Math.min(Hh, seat + 0.18), d, -w / 2 + arm / 2, Math.min(Hh, seat + 0.18) / 2, 0, COL.white)
      B(arm, Math.min(Hh, seat + 0.18), d, w / 2 - arm / 2, Math.min(Hh, seat + 0.18) / 2, 0, COL.white)
      for (const s of [-1, 1]) B(w / 2 - arm - 0.03, 0.12, d * 0.6, s * (w / 4 - arm / 2 + 0.0), seat + 0.06, d * 0.08, COL.soft)
      break
    }
    case 'bed': {
      const base = Math.min(0.3, Hh * 0.55)
      B(w, base, d, 0, base / 2, 0, COL.wood)
      B(w - 0.06, Hh - base, d - 0.06, 0, base + (Hh - base) / 2, 0, COL.white)
      const head = d > w ? [w, -d / 2] : [d, -w / 2]
      for (const s of [-1, 1]) B(head[0] * 0.38, 0.12, 0.35, s * head[0] * 0.22, Hh + 0.06, head[1] + 0.3, COL.soft)
      B(w, Hh + 0.45, 0.08, 0, (Hh + 0.45) / 2, -d / 2 + 0.04, COL.wood)
      break
    }
    case 'table': case 'desk': {
      const top = 0.04
      B(w, top, d, 0, Hh - top / 2, 0, COL.wood)
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) B(0.05, Hh - top, 0.05, sx * (w / 2 - 0.06), (Hh - top) / 2, sz * (d / 2 - 0.06), COL.dark)
      break
    }
    case 'chair': {
      const seat = Math.min(0.46, Hh * 0.6)
      B(w * 0.9, 0.05, d * 0.9, 0, seat, 0, COL.wood)
      B(w * 0.9, Hh - seat, 0.05, 0, seat + (Hh - seat) / 2, -d * 0.42, COL.wood)
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) B(0.035, seat, 0.035, sx * w * 0.4, seat / 2, sz * d * 0.4, COL.dark)
      break
    }
    case 'counter': B(w, Hh - 0.04, d, 0, (Hh - 0.04) / 2, 0, COL.white); B(w + 0.02, 0.04, d + 0.02, 0, Hh - 0.02, 0, COL.dark); break
    case 'tv': {
      // A screen on a low unit, or on the wall when it is thin.
      const sh = Math.min(0.9, w * 0.58), onWall = d < 0.2
      if (!onWall) B(w * 1.05, 0.45, d, 0, 0.225, 0, COL.wood)
      B(w, sh, 0.05, 0, onWall ? Math.max(1.0, Hh - sh / 2) : 0.45 + 0.08 + sh / 2, onWall ? 0 : -d * 0.15, 0x111114, { roughness: 0.25, metalness: 0.2 })
      break
    }
    case 'fridge': B(w, Hh, d, 0, Hh / 2, 0, COL.metal, { metalness: 0.3, roughness: 0.4 }); break
    case 'shelf': B(w, Hh, d, 0, Hh / 2, 0, COL.wood); break
    case 'toilet': B(w * 0.8, 0.4, d * 0.7, 0, 0.2, d * 0.1, 0xffffff); B(w * 0.8, 0.35, 0.18, 0, 0.55, -d / 2 + 0.09, 0xffffff); break
    case 'bath': B(w, 0.55, d, 0, 0.275, 0, 0xffffff); B(w - 0.12, 0.02, d - 0.12, 0, 0.56, 0, 0xcfe3ea); break
    case 'sink': B(w, Hh, d, 0, Hh / 2, 0, COL.white); B(w * 0.5, 0.03, d * 0.5, 0, Hh + 0.01, 0, COL.metal); break
    case 'plant': C(Math.min(w, d) * 0.3, 0.4, 0, 0.2, 0, COL.pot); add(new THREE.Mesh(new THREE.IcosahedronGeometry(Math.min(w, d) * 0.45, 1), mat(COL.plant))).position.set(0, Math.max(0.7, Hh * 0.7), 0); break
    case 'lamp': C(0.12, 0.03, 0, 0.015, 0, COL.dark); B(0.025, Hh - 0.3, 0.025, 0, (Hh - 0.3) / 2, 0, COL.dark); C(0.18, 0.3, 0, Hh - 0.15, 0, 0xfff4dc); break
    case 'stairs': { const n = Math.max(3, Math.round(Hh / 0.18)); for (let i = 0; i < n; i++) B(w, (i + 1) * Hh / n, d / n, 0, (i + 1) * Hh / n / 2, -d / 2 + (i + 0.5) * d / n, i % 2 ? COL.wood : 0xc79a6a); break }
    case 'cabinet': B(w, Hh, d, 0, Hh / 2, 0, COL.white); break
    default: B(w, Hh, d, 0, Hh / 2, 0, COL.soft)
  }
  return g
}

// Floor looks, drawn once each: planks, square tiles, stone flags, carpet, plain concrete.
const textures = new Map()
function floorTexture(THREE, kind) {
  if (textures.has(kind)) return textures.get(kind)
  const c = document.createElement('canvas'), S = 512
  c.width = c.height = S
  const x = c.getContext('2d')
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  if (kind === 'tile') {
    x.fillStyle = '#e9e6e1'; x.fillRect(0, 0, S, S)
    const n = 8, t = S / n
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { x.fillStyle = `hsl(210, 12%, ${86 + rnd() * 6}%)`; x.fillRect(i * t + 2, j * t + 2, t - 4, t - 4) }
  } else if (kind === 'stone') {
    x.fillStyle = '#b9b3aa'; x.fillRect(0, 0, S, S)
    const n = 4, t = S / n
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { x.fillStyle = `hsl(35, 8%, ${62 + rnd() * 12}%)`; x.fillRect(i * t + 3, j * t + 3, t - 6, t - 6) }
  } else if (kind === 'carpet') {
    x.fillStyle = '#d7d2ca'; x.fillRect(0, 0, S, S)
    for (let i = 0; i < 6000; i++) { x.fillStyle = `rgba(0,0,0,${rnd() * 0.05})`; x.fillRect(rnd() * S, rnd() * S, 2, 2) }
  } else if (kind === 'concrete') {
    x.fillStyle = '#c9c6c1'; x.fillRect(0, 0, S, S)
    for (let i = 0; i < 4000; i++) { x.fillStyle = `rgba(0,0,0,${rnd() * 0.06})`; x.fillRect(rnd() * S, rnd() * S, 3, 3) }
  } else {
    // Planks: 8 to a tile, each its own warm brown, ends staggered.
    const n = 8, t = S / n
    for (let i = 0; i < n; i++) {
      let y = -rnd() * S
      while (y < S) {
        const len = S * (0.45 + rnd() * 0.5)
        x.fillStyle = `hsl(${28 + rnd() * 6}, ${42 + rnd() * 10}%, ${50 + rnd() * 10}%)`
        x.fillRect(i * t, y, t - 2, len - 2)
        for (let k = 0; k < 6; k++) { x.fillStyle = `rgba(80,45,20,${0.04 + rnd() * 0.05})`; x.fillRect(i * t + rnd() * t, y, 1, len - 2) }
        y += len
      }
    }
    x.fillStyle = 'rgba(70,40,20,.35)'
    for (let i = 0; i < n; i++) x.fillRect(i * t + t - 2, 0, 2, S)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  textures.set(kind, tex)
  return tex
}

// A room's name from what is in it, when nobody has named it: a guess the Assistant is told is a guess. Kitchen and
// living room go to one room each (the one with most of what makes it one); bedrooms can be several.
const guesses = new WeakMap()
export function guessName(M, r) {
  if (!guesses.has(M)) guesses.set(M, guessAll(M))
  return guesses.get(M)[r.id] || ''
}
function guessAll(M) {
  const lab = unrle(M.grid.rle, M.grid.w * M.grid.h), out = {}
  const roomOf = o => { const x = Math.floor((o.at[0] - M.grid.x0) / M.grid.cell), y = Math.floor((o.at[1] - M.grid.z0) / M.grid.cell); return x >= 0 && y >= 0 && x < M.grid.w && y < M.grid.h ? M.rooms[lab[y * M.grid.w + x] - 1] : null }
  const score = {}
  for (const o of M.objects || []) { const r = roomOf(o); if (r) { score[r.id] ||= {}; score[r.id][o.kind] = (score[r.id][o.kind] || 0) + o.size[0] * o.size[1] } }
  const sc = (r, ...k) => k.reduce((a, x) => a + (score[r.id]?.[x] || 0), 0)
  const once = (name, ...kinds) => { const best = M.rooms.filter(r => !r.name && !out[r.id] && sc(r, ...kinds) > 0).sort((a, b) => sc(b, ...kinds) - sc(a, ...kinds))[0]; if (best && !M.rooms.some(r => r.name === name)) out[best.id] = name }
  for (const r of M.rooms) if (!r.name && sc(r, 'toilet', 'bath') > 0) out[r.id] = 'Bathroom'
  once('Kitchen', 'counter', 'fridge')
  once('Living room', 'sofa', 'tv')
  for (const r of M.rooms) if (!r.name && !out[r.id] && sc(r, 'bed') > 0) out[r.id] = 'Bedroom'
  once('Office', 'desk')
  return out
}

// Which way a scan's walls run (radians, 0 to 90°): two scans of one home line up when these match.
export function wallAngle(THREE, meshes) {
  const T = triangles(THREE, meshes)
  return T.n ? mainAngle(T, levels(T).floor) : 0
}

// ---------- lining scans up ----------
// Each scan comes with its own starting point. To join them into one house, each is turned so its walls run along the
// axes (one of four ways), then slid over the scans already placed until its walls lie on their walls without crossing
// their floors. Scans are placed biggest first, then whichever fits best next. Floors are put at the same height.
//   prints: [{ id, meshes }] with each scan's group at no move and no turn
//   -> [{ id, spin (degrees), x, y, z, score }]
export function lineUp(THREE, prints) {
  const P = prints.map(p => {
    const T = triangles(THREE, p.meshes)
    const { floor } = levels(T)
    return { id: p.id, T, floor, angle: mainAngle(T, floor), size: T.n }
  }).filter(p => p.size > 50)
  if (!P.length) return []
  P.sort((a, b) => b.size - a.size)
  const C = 0.2, F = 0.05
  const first = P[0], out = [{ id: first.id, spin: deg(first.angle), x: 0, y: 0, z: 0, score: 1 }]
  const placed = [{ p: first, th: first.angle, x: 0, z: 0 }]
  const left = P.slice(1)
  while (left.length) {
    const merged = merge(placed, C)
    let best = null
    for (const p of left) for (let k = 0; k < 4; k++) {
      const th = p.angle + k * Math.PI / 2, r = raster(p, th, C), hit = search(merged, r)
      if (hit && (!best || hit.score > best.score)) best = { p, th, ...hit }
    }
    if (!best) break
    // Finer: 5 cm steps around the best 20 cm spot.
    const mf = merge(placed, F), rf = raster(best.p, best.th, F)
    const near = search(mf, rf, [Math.round(best.x / F), Math.round(best.z / F)], 5)
    const x = near ? near.x : best.x, z = near ? near.z : best.z
    out.push({ id: best.p.id, spin: deg(best.th), x: r2(x), y: r3(first.floor - best.p.floor), z: r2(z), score: Math.round(best.score) })
    placed.push({ p: best.p, th: best.th, x, z })
    left.splice(left.indexOf(best.p), 1)
  }
  return out
}
const deg = a => Math.round(((a * 180 / Math.PI) % 360 + 360) % 360 * 10) / 10

// A scan seen from above, turned by th (as a group's rotation.y), on a grid of C metres: its wall cells and open floor
// cells, as integer cell coordinates.
function raster(p, th, C) {
  const T = p.T, c = Math.cos(th), s = Math.sin(th), wall = new Map(), floor = new Map()
  for (let i = 0; i < T.n; i++) {
    const y = T.cy[i] - p.floor
    const isWall = Math.abs(T.ny[i]) < 0.25 && y > 0.9 && y < 2.0, isFloor = Math.abs(T.ny[i]) > 0.8 && Math.abs(y) < 0.12
    if (!isWall && !isFloor) continue
    const x = Math.floor((T.cx[i] * c + T.cz[i] * s) / C), z = Math.floor((-T.cx[i] * s + T.cz[i] * c) / C), k = x * 100003 + z
    const m = isWall ? wall : floor
    const e = m.get(k)
    if (e) e[2] += T.area[i]; else m.set(k, [x, z, T.area[i]])
  }
  const W = [...wall.values()].filter(e => e[2] > C * 0.9 * 0.2)
  const wk = new Set(W.map(e => e[0] * 100003 + e[1]))
  const Fl = [...floor.values()].filter(e => e[2] > C * C * 0.2 && !wk.has(e[0] * 100003 + e[1]))
  return { W: W.map(e => [e[0], e[1]]), F: Fl.map(e => [e[0], e[1]]) }
}

// The placed scans as dense grids: wall (spread a cell each way, as the two faces of one wall are a cell or so apart) and floor.
function merge(placed, C) {
  const rs = placed.map(q => ({ r: raster(q.p, q.th, C), dx: Math.round(q.x / C), dz: Math.round(q.z / C) }))
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
  for (const { r, dx, dz } of rs) for (const [x, z] of [...r.W, ...r.F]) { x0 = Math.min(x0, x + dx); x1 = Math.max(x1, x + dx); z0 = Math.min(z0, z + dz); z1 = Math.max(z1, z + dz) }
  x0 -= 2; z0 -= 2; x1 += 2; z1 += 2
  const w = x1 - x0 + 1, h = z1 - z0 + 1, wall = new Float32Array(w * h), floor = new Uint8Array(w * h), core = []
  for (const { r, dx, dz } of rs) {
    for (const [x, z] of r.F) floor[(z + dz - z0) * w + (x + dx - x0)] = 1
    for (const [x, z] of r.W) {
      const cx = x + dx - x0, cz = z + dz - z0
      core.push([cx, cz])
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const k = (cz + j) * w + cx + i; wall[k] = Math.max(wall[k], i || j ? 0.6 : 1) }
    }
  }
  return { x0, z0, w, h, wall, floor, core, C }
}

// The best slide for a new scan (in metres): its walls on walls and its floor on floor; a cost for its walls across open
// floor here, and for these walls across its open floor.
function search(M, r, around = null, reach = 0) {
  if (!r.W.length) return null
  const { w, h, wall, floor, x0, z0, C } = M
  let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity
  for (const [x, z] of r.F.length ? r.F : r.W) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); bz0 = Math.min(bz0, z); bz1 = Math.max(bz1, z) }
  // dx, dz: the new scan's cell (x, z) lands on the grid's cell (x + dx - x0, z + dz - z0).
  const lo = around ? [around[0] - reach, around[1] - reach] : [x0 - bx1, z0 - bz1]
  const hi = around ? [around[0] + reach, around[1] + reach] : [x0 + w - 1 - bx0, z0 + h - 1 - bz0]
  // The new scan's own floor, as a dense grid, to check this grid's walls against.
  const fw = bx1 - bx0 + 1, fh = bz1 - bz0 + 1, mine = new Uint8Array(fw * fh)
  for (const [x, z] of r.F) mine[(z - bz0) * fw + (x - bx0)] = 1
  const WX = Int32Array.from(r.W, e => e[0] - x0), WZ = Int32Array.from(r.W, e => e[1] - z0)
  const Fs = r.F.filter((_, i) => i % 2 === 0), FX = Int32Array.from(Fs, e => e[0] - x0), FZ = Int32Array.from(Fs, e => e[1] - z0)
  const core = M.core
  let best = null
  for (let dx = lo[0]; dx <= hi[0]; dx++) for (let dz = lo[1]; dz <= hi[1]; dz++) {
    let match = 0, cross = 0
    for (let i = 0; i < WX.length; i++) {
      const x = WX[i] + dx, z = WZ[i] + dz
      if (x < 0 || z < 0 || x >= w || z >= h) continue
      const k = z * w + x
      if (wall[k]) match += wall[k]; else if (floor[k]) cross++
    }
    if (match < WX.length * 0.08) continue
    let pile = 0
    for (let i = 0; i < FX.length; i++) {
      const x = FX[i] + dx, z = FZ[i] + dz
      if (x >= 0 && z >= 0 && x < w && z < h && floor[z * w + x]) pile++
    }
    for (let i = 0; i < core.length; i++) {
      // A wall here, in the new scan's own cells.
      const x = core[i][0] + x0 - dx - bx0, z = core[i][1] + z0 - dz - bz0
      if (x >= 0 && z >= 0 && x < fw && z < fh && mine[z * fw + x]) cross++
    }
    // Scans of one home overlap (a closer scan of a room already in a whole-floor scan, or a doorway seen from both
    // sides): floor on floor counts for it, walls through open floor count against.
    const score = match + pile * 2 * 0.25 - cross * 1.2
    if (!best || score > best.score) best = { x: dx * C, z: dz * C, score }
  }
  return best
}
