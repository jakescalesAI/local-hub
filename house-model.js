// The House tab's model of the home: walls, rooms and furniture read from the scans, then drawn the same clean way every
// time (white walls with dark tops, wood or tiled floors, plain furniture, on a white base), whatever the scans looked like.
//
//   analyse(THREE, meshes, keep) -> model    reads a model from scan meshes (already in metres, up being up, lined up)
//   build(THREE, model)          -> Group    draws it
//
// A model is plain JSON, kept in the plan (house.mjs checks it) and edited by the page and by the Assistant:
//   { v: 2, angle, floor, height,                     the walls' main direction (radians), the main floor's level, wall height (m)
//     levels:  [{ floor, name }],                     each storey, lowest first: its floor's height in the world
//     grids:   [{ x0, z0, cell, w, h, rle }],         per storey: which room each cell of its floor is in (room index + 1, 0 = none)
//     walls:   [{ id, level, a: [u, v], b: [u, v] }], straight walls, 12 cm thick, in the model's frame
//     rooms:   [{ id, level, name, floor, walls?, at: [u, v], area }],   floor: wood | tile | stone | carpet | concrete; walls: #rrggbb
//     objects: [{ id, level, kind, at: [u, v], size: [w, d, h], turn }] }   kind: one of KINDS; turn: which way its front faces
// The model's frame (u, v) is the world turned so the walls run along the axes: world x = u·cos a − v·sin a, z = u·sin a + v·cos a.
// A thing's front faces +v at turn 0, +u at 1, −v at 2, −u at 3.

export const KINDS = ['sofa', 'sectional', 'armchair', 'bed', 'table', 'coffeetable', 'desk', 'chair', 'stool', 'counter', 'stove', 'sink', 'fridge', 'cabinet', 'dresser', 'nightstand', 'shelf', 'tv', 'monitor', 'speaker', 'toilet', 'bath', 'shower', 'basin', 'washer', 'dryer', 'plant', 'lamp', 'rug', 'stairs', 'box']
export const FLOORS = ['wood', 'tile', 'stone', 'carpet', 'concrete']

const CELL = 0.05 // the grid the scan is read on, in metres
const ROOM_CELL = 0.1 // the grid rooms are kept on

// ---------- reading a model from scans ----------
export function analyse(THREE, meshes, old = null) {
  const tris = triangles(THREE, meshes)
  if (tris.n < 50) throw new Error('The scan has too little in it to read walls from.')
  const floors = storeys(tris)
  let main = floors.reduce((m, f, i) => (f.area > floors[m].area ? i : m), 0)
  const angle = mainAngle(tris, floors[main].floor)
  const c = Math.cos(angle), s = Math.sin(angle)
  const U = (x, z) => x * c + z * s, V = (x, z) => -x * s + z * c

  // Everything on a 5 cm grid, in the model's frame; every storey on the same grid.
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity
  for (let i = 0; i < tris.n; i++) { const u = U(tris.cx[i], tris.cz[i]), v = V(tris.cx[i], tris.cz[i]); if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v }
  u0 -= 0.3; v0 -= 0.3; u1 += 0.3; v1 += 0.3
  const W = Math.ceil((u1 - u0) / CELL), H = Math.ceil((v1 - v0) / CELL)
  if (W * H > 4e6) throw new Error('The scans cover too big an area to read: line them up first.')
  const gu = new Int32Array(tris.n), gv = new Int32Array(tris.n), nu = new Float32Array(tris.n), nv = new Float32Array(tris.n)
  for (let i = 0; i < tris.n; i++) {
    gu[i] = Math.floor((U(tris.cx[i], tris.cz[i]) - u0) / CELL); gv[i] = Math.floor((V(tris.cx[i], tris.cz[i]) - v0) / CELL)
    nu[i] = U(tris.nx[i], tris.nz[i]); nv[i] = V(tris.nx[i], tris.nz[i])
  }
  const levels = [], grids = [], walls = [], rooms = [], objects = []
  floors.forEach((f, L) => {
    const top = L + 1 < floors.length ? floors[L + 1].floor - 0.05 : Infinity, height = Math.min(3.4, top - f.floor)
    const wallU = new Float32Array(W * H), wallV = new Float32Array(W * H), floorA = new Float32Array(W * H), topA = new Float32Array(W * H), topY = new Float32Array(W * H)
    for (let i = 0; i < tris.n; i++) {
      if (tris.cy[i] >= top || gu[i] < 0 || gv[i] < 0 || gu[i] >= W || gv[i] >= H) continue
      const y = tris.cy[i] - f.floor, a = tris.area[i], ny = tris.ny[i], k = gv[i] * W + gu[i]
      if (y < -0.2) continue
      if (Math.abs(ny) < 0.25 && y > 0.9 && y < Math.min(2.1, height - 0.15)) { if (Math.abs(nv[i]) > Math.abs(nu[i])) wallU[k] += a; else wallV[k] += a }
      else if (Math.abs(ny) > 0.8 && Math.abs(y) < 0.2) floorA[k] += a
      else if (ny > 0.7 && y > 0.18 && y < Math.min(2.6, height)) { topA[k] += a; if (y > topY[k]) topY[k] = y }
    }
    if (globalThis.__houseDebug) (globalThis.__houseDebug.levels ||= [])[L] = { W, H, u0, v0, wallU, wallV, floorA, topA }
    const found = snap([...runs(wallU, W, H, 'u', u0, v0), ...runs(wallV, W, H, 'v', u0, v0)]).map(w => ({ a: w.a.map(r2), b: w.b.map(r2) }))
    // Names from the last model stay with the room at the same spot on the same storey.
    const oldHere = old ? { angle: old.angle, rooms: (old.rooms || []).filter(r => Math.abs((old.levels?.[r.level ?? 0]?.floor ?? old.floor) - f.floor) < 1) } : null
    const wallE = new Float32Array(W * H)
    for (let i = 0; i < W * H; i++) wallE[i] = wallU[i] + wallV[i]
    const got = findRooms(found, floorA, topA, W, H, u0, v0, oldHere, angle, wallE)
    const base = rooms.length
    got.rooms.forEach((r, i) => rooms.push({ ...r, id: `r${base + i + 1}`, level: L, _n: base + i + 1 }))
    grids.push({ ...got.grid, rle: got.grid.rle.map((n, i) => (i % 2 === 0 && n ? n + base : n)) })
    for (const wl of got.walls) walls.push({ id: `w${walls.length + 1}`, level: L, a: wl.a, b: wl.b })
    for (const o of findObjects(topA, topY, wallU, wallV, W, H, u0, v0)) objects.push({ ...o, id: `o${objects.length + 1}`, level: L })
    levels.push({ floor: r3(f.floor), name: '' })
  })
  // A "storey" with under 10 m² of rooms is a landing on the stairs, not a floor: its rooms and things go.
  for (let L = levels.length - 1; L >= 0; L--) {
    if (L === main || rooms.filter(r => r.level === L).reduce((a, r) => a + r.area, 0) >= 10) continue
    const gone = new Set(rooms.filter(r => r.level === L).map(r => r.id))
    levels.splice(L, 1); grids.splice(L, 1)
    for (const list of [rooms, walls, objects]) for (let i = list.length - 1; i >= 0; i--) { if (list[i].level === L) list.splice(i, 1); else if (list[i].level > L) list[i].level-- }
    if (L < main) main--
    void gone
  }
  // Room numbers in the grids follow the rooms list: renumber after any storey went.
  const renum = new Map()
  rooms.forEach((r, i) => { renum.set(r._n, i + 1); r.id = `r${i + 1}` })
  grids.forEach(g => { g.rle = g.rle.map((n, i) => (i % 2 === 0 && n ? renum.get(n) || 0 : n)) })
  rooms.forEach(r => delete r._n)
  walls.forEach((wl, i) => { wl.id = `w${i + 1}` }); objects.forEach((o, i) => { o.id = `o${i + 1}` })
  // With three storeys or more, the main floor is the second from the bottom (a basement under it), whichever is biggest.
  if (levels.length >= 3) main = 1
  // Storeys are named from the main one: the basement below it, upstairs above.
  levels.forEach((l, i) => { l.name = i === main ? (levels.length > 1 ? 'Main floor' : 'Home') : i < main ? (main - i === 1 ? 'Basement' : `Lower level ${main - i}`) : (['2nd floor', '3rd floor'][i - main - 1] || `Floor ${i - main + 1}`) })
  const M = { v: 2, angle: r3(angle), floor: levels[main].floor, main, height: 2.4, levels, grids, walls, rooms, objects, ...(old?.style ? { style: old.style } : {}) }
  for (const o of M.objects) o.turn = faceOf(M, o)
  return M
}

// Storeys: the floor heights with a lot of flat area facing up (or down: scans flip faces), at least 2 m apart, each with
// walls above it. Lowest first.
function storeys(T) {
  // A scan keeps its faces one way round: floors face up, ceilings face down. Only floors count here, so a ceiling is
  // never taken for the storey above.
  const bins = new Map(), ceil = new Map()
  for (let i = 0; i < T.n; i++) {
    if (T.ny[i] > 0.9) { const k = Math.round(T.cy[i] / 0.05); bins.set(k, (bins.get(k) || 0) + T.area[i]) }
    else if (T.ny[i] < -0.9) { const k = Math.round(T.cy[i] / 0.05); ceil.set(k, (ceil.get(k) || 0) + T.area[i]) }
  }
  const near = k => (bins.get(k - 1) || 0) + (bins.get(k) || 0) + (bins.get(k + 1) || 0)
  const cand = [...bins.keys()].map(k => [k * 0.05, near(k)]).sort((p, q) => q[1] - p[1])
  const top = cand[0]?.[1] || 0, out = []
  for (const [y, a] of cand) {
    if (a < top * 0.08 || out.length >= 4) break
    if (out.some(f => Math.abs(f.floor - y) < 2.4)) continue // a storey is at least 2.4 m: closer is a landing or a step
    // A floor has walls standing on it; a ceiling or a flat roof seen from inside doesn't.
    let wall = 0
    for (let i = 0; i < T.n; i++) if (Math.abs(T.ny[i]) < 0.25 && T.cy[i] > y + 0.9 && T.cy[i] < y + 1.9) wall += T.area[i]
    if (wall < a * 0.15) continue
    // How high its ceiling is (the most ceiling 1.9 to 3.6 m above it): storeys of two scans that are one storey have
    // the same, so a basement's low ceiling tells it from the main floor's.
    let cBest = 0, clear = null
    for (const [k, ca] of ceil) { const h = k * 0.05 - y; if (h > 1.9 && h < 3.6 && ca > cBest) { cBest = ca; clear = h } }
    out.push({ floor: y, area: a, clear: cBest > a * 0.1 ? clear : null })
  }
  if (!out.length) { const { floor } = levels(T); out.push({ floor, area: 1 }) }
  return out.sort((p, q) => p.floor - q.floor)
}

// The most each kind of thing can measure (long side, short side, height): a box drawn around something in a picture,
// or a scan that ran two pieces together, is cut down to a real size for its kind, keeping which way it runs.
const LARGEST = { sofa: [2.8, 1.05, 0.9], sectional: [3.3, 2.5, 0.9], armchair: [1.0, 0.95, 1.0], bed: [2.2, 2.0, 0.65], table: [2.6, 1.2, 0.78], coffeetable: [1.4, 0.8, 0.5], desk: [1.9, 0.85, 0.78], chair: [0.6, 0.6, 1.0], stool: [0.5, 0.5, 0.8], counter: [6, 0.7, 0.95], stove: [0.8, 0.7, 0.95], sink: [1.3, 0.7, 0.95], fridge: [1.0, 0.85, 1.9], cabinet: [2.4, 0.7, 2.2], dresser: [1.8, 0.6, 1.2], nightstand: [0.6, 0.5, 0.7], shelf: [2.4, 0.5, 2.1], tv: [2.0, 0.5, 1.2], monitor: [0.8, 0.3, 0.5], speaker: [0.5, 0.4, 1.1], toilet: [0.75, 0.45, 0.8], bath: [1.8, 0.85, 0.6], shower: [1.3, 1.2, 2.1], basin: [1.3, 0.6, 0.95], washer: [0.7, 0.65, 0.95], dryer: [0.7, 0.65, 0.95], plant: [0.9, 0.9, 1.6], lamp: [0.5, 0.5, 1.7], rug: [3.6, 2.7, 0.03], stairs: [4.5, 1.6, 3.0], box: [1, 1, 1] }
export function fitKind(kind, size) {
  const m = LARGEST[kind]
  if (!m) return size
  const [w, d, h] = size, longU = w >= d
  const long = Math.min(Math.max(w, d), m[0]), short = Math.min(Math.min(w, d), m[1])
  const r = n => Math.round(n * 100) / 100
  return longU ? [r(long), r(short), r(Math.min(h, m[2]))] : [r(short), r(long), r(Math.min(h, m[2]))]
}

// Which way a thing faces: its back to the nearest wall along one of its sides (sofas, beds, TVs, desks, counters…);
// things that stand free (tables, chairs, rugs) keep the way they were.
const BACKED = new Set(['sofa', 'sectional', 'armchair', 'bed', 'desk', 'counter', 'stove', 'sink', 'fridge', 'cabinet', 'dresser', 'nightstand', 'shelf', 'tv', 'monitor', 'toilet', 'basin', 'washer', 'dryer', 'speaker'])
// Wide things face across their long side (a TV, a sofa, a counter); a bed's head end is a short side.
const WIDE = new Set(['sofa', 'sectional', 'desk', 'counter', 'sink', 'stove', 'cabinet', 'dresser', 'shelf', 'tv', 'monitor', 'washer', 'dryer', 'basin', 'table', 'coffeetable', 'rug', 'bath'])
export function faceOf(M, o) {
  const [W, D] = o.size, [u, v] = o.at, longU = W >= D
  // Facing across the long side means turn 0 or 2 when it is long along u, 1 or 3 when long along v.
  const plain = o.kind === 'bed' ? (longU ? 1 : 0) : WIDE.has(o.kind) ? (longU ? 0 : 1) : o.turn || 0
  if (!BACKED.has(o.kind)) return plain
  let best = null
  for (const wl of M.walls) {
    if ((wl.level ?? 0) !== (o.level ?? 0)) continue
    const alongU = Math.abs(wl.b[0] - wl.a[0]) > Math.abs(wl.b[1] - wl.a[1])
    if (WIDE.has(o.kind) && alongU !== longU) continue
    if (o.kind === 'bed' && alongU === longU && Math.abs(W - D) > 0.25) continue
    const lo = alongU ? Math.min(wl.a[0], wl.b[0]) : Math.min(wl.a[1], wl.b[1]), hi = alongU ? Math.max(wl.a[0], wl.b[0]) : Math.max(wl.a[1], wl.b[1])
    // The wall must run alongside the thing, not just past a corner of it.
    const span = alongU ? [u - W / 2, u + W / 2] : [v - D / 2, v + D / 2]
    if (Math.min(hi, span[1]) - Math.max(lo, span[0]) < Math.min(0.3, (span[1] - span[0]) * 0.5)) continue
    const line = alongU ? wl.a[1] : wl.a[0], c = alongU ? v : u, half = alongU ? D / 2 : W / 2
    const gap = Math.abs(line - c) - half
    if (gap > 0.6 || gap < -0.3) continue
    // Back to that wall: the front faces away from it.
    const turn = alongU ? (line < c ? 0 : 2) : (line < c ? 1 : 3)
    if (!best || gap < best[0]) best = [gap, turn]
  }
  return best ? best[1] : plain
}

// Too small to be that kind of thing at all: a fragment of something, not the thing.
const SMALLEST = { sofa: [1.2, 0.6], sectional: [1.8, 1.2], bed: [1.6, 0.8], bath: [1.3, 0.6], table: [0.5, 0.5], desk: [0.8, 0.4], counter: [0.5, 0.4], dresser: [0.6, 0.3], cabinet: [0.4, 0.3], shelf: [0.5, 0.2], fridge: [0.5, 0.5], shower: [0.7, 0.7], washer: [0.5, 0.5], dryer: [0.5, 0.5], armchair: [0.55, 0.55] }
export function tooSmall(kind, size) {
  const m = SMALLEST[kind]
  if (!m) return false
  return Math.max(size[0], size[1]) < m[0] * 0.6 || Math.min(size[0], size[1]) < m[1] * 0.5
}

// Which room a spot on a storey is in (a room, or null).
export function roomAt(M, at, level = 0) {
  const g = M.grids?.[level]
  if (!g?.w) return null
  const x = Math.floor((at[0] - g.x0) / g.cell), y = Math.floor((at[1] - g.z0) / g.cell)
  if (x < 0 || y < 0 || x >= g.w || y >= g.h) return null
  let k = 0
  const i = y * g.w + x
  for (let j = 0; j + 1 < g.rle.length; j += 2) { if (i < k + g.rle[j + 1]) return M.rooms[g.rle[j] - 1] || null; k += g.rle[j + 1] }
  return null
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
  const MIN = 0.009 // m² of wall face in a 5 cm cell for it to count (a fully seen wall gives about 0.06)
  const lines = along === 'u' ? H : W, len = along === 'u' ? W : H
  const at = (line, i) => (along === 'u' ? A[line * W + i] : A[i * W + line])
  const segs = []
  for (let line = 0; line < lines; line++) {
    let start = -1, last = -1
    for (let i = 0; i <= len; i++) {
      // A cell counts if it, or a row up to 10 cm either side, has wall in it: walls seen at an angle smear over rows,
      // and a long wall drifts a few centimetres along its length where the phone's tracking drifted.
      let e = 0
      if (i < len) for (let k = -2; k <= 2; k++) { const l = line + k; if (l >= 0 && l < lines) { const x = at(l, i); if (x > e) e = x } }
      const on = e > MIN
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
function findRooms(walls, floorA, topA, W, H, u0, v0, old, angle, wallE) {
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
  // Every bit of wall the scan saw stands in the way, not only the walls that came out as straight lines: a wall that
  // drifted, or was half hidden by furniture, still keeps two rooms apart.
  if (wallE) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wallE[y * W + x] > 0.009) block[Math.floor(y / k) * w + Math.floor(x / k)] = 1
  // Inside is also any space walls close in (even if its floor wasn't seen): what can't be reached from the edge of the
  // scan without crossing a wall, with gaps under 40 cm in the walls closed for this.
  {
    const wide = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (block[y * w + x]) for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const xx = x + i, yy = y + j; if (xx >= 0 && yy >= 0 && xx < w && yy < h) wide[yy * w + xx] = 1 }
    const out = new Uint8Array(w * h), st = []
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x === 0 || y === 0 || x === w - 1 || y === h - 1) && !wide[y * w + x]) { out[y * w + x] = 1; st.push(y * w + x) }
    while (st.length) {
      const c = st.pop(), x = c % w, y = (c - x) / w
      for (const j of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, y > 0 ? c - w : -1, y < h - 1 ? c + w : -1]) if (j >= 0 && !out[j] && !wide[j]) { out[j] = 1; st.push(j) }
    }
    // Only enclosed spaces next to seen floor count, so a closed box of furniture faces in the yard doesn't become a room.
    inside = Uint8Array.from(inside, (v, i) => (v || (!out[i] && !wide[i]) ? 1 : 0))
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
  // Rooms snapped to the walls: the walls' lines cut the floor into rectangles, and each rectangle goes to the room most
  // of it is in (the rooms having been found from every bit of wall the scan saw), or to outside; so rooms are clean
  // shapes that end at their walls, and split where the scan's walls split them.
  const cuts = (vals, max) => [...new Set([0, max, ...vals.map(v => Math.max(0, Math.min(max, Math.round(v))))])].sort((p, q) => p - q)
  const vWalls = walls.filter(wl => Math.abs(wl.b[0] - wl.a[0]) < Math.abs(wl.b[1] - wl.a[1])), uWalls = walls.filter(wl => !vWalls.includes(wl))
  const xs = cuts(vWalls.map(wl => (wl.a[0] - u0) / ROOM_CELL), w), zs = cuts(uWalls.map(wl => (wl.a[1] - v0) / ROOM_CELL), h)
  const snapped = new Int32Array(w * h)
  for (let a = 0; a + 1 < xs.length; a++) for (let b = 0; b + 1 < zs.length; b++) {
    const count = new Map()
    let n = 0, ins = 0
    for (let y = zs[b]; y < zs[b + 1]; y++) for (let x = xs[a]; x < xs[a + 1]; x++) { n++; const l = label[y * w + x]; if (l) count.set(l, (count.get(l) || 0) + 1); if (inside[y * w + x]) ins++ }
    let best = 0, bc = 0
    for (const [l, c] of count) if (c > bc) { bc = c; best = l }
    if (!best || bc < n * 0.35 || ins < n * 0.45) continue
    for (let y = zs[b]; y < zs[b + 1]; y++) for (let x = xs[a]; x < xs[a + 1]; x++) snapped[y * w + x] = best
  }
  label.set(snapped)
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
      if (hit && !hit.name) { hit.name = r.name; hit.floor = r.floor || hit.floor; if (r.auto) hit.auto = true; if (r.walls) hit.walls = r.walls }
    }
  }
  // Walls where rooms meet: along the outline of the house everywhere (closing it), and between two rooms wherever the
  // scan saw wall along that line, with the gaps it didn't (doorways, openings) left open.
  const edge = [], k2 = ROOM_CELL / CELL
  // Wall seen near a point on a room edge: any 5 cm cell within 10 cm of it.
  const seenAt = (u, v) => {
    if (!wallE) return false
    const gx = Math.floor((u - u0) / CELL), gy = Math.floor((v - v0) / CELL)
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) { const x = gx + i, y = gy + j; if (x >= 0 && y >= 0 && x < W && y < H && wallE[y * W + x] > 0.006) return true }
    return false
  }
  // Runs along one boundary line: on while the two sides differ (and, between rooms, the wall is seen), gaps under 30 cm closed.
  const scan = (n, sideA, sideB, pt) => {
    let start = -1, last = -1
    const push = (s0, s1) => { if (s1 - s0 >= 3) edge.push({ a: pt(s0), b: pt(s1) }) }
    for (let i = 0; i <= n; i++) {
      const A = i < n ? sideA(i) : 0, B = i < n ? sideB(i) : 0
      const differ = i < n && A !== B
      const on = differ && (!A || !B || (() => { const p0 = pt(i), p1 = pt(i + 1); return seenAt((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2) })())
      if (on) { if (start < 0) start = i; last = i }
      else if (start >= 0 && (!differ || i - last > 3)) { push(start, last + 1); start = -1 }
    }
    if (start >= 0) push(start, last + 1)
  }
  for (let y = 0; y <= h; y++) scan(w, x => (y > 0 ? out[(y - 1) * w + x] : 0), x => (y < h ? out[y * w + x] : 0), x => [u0 + x * ROOM_CELL, v0 + y * ROOM_CELL])
  for (let x = 0; x <= w; x++) scan(h, y => (x > 0 ? out[y * w + x - 1] : 0), y => (x < w ? out[y * w + x] : 0), y => [u0 + x * ROOM_CELL, v0 + y * ROOM_CELL])
  // Seen walls that run inside one room (not on any room edge) are dropped: tall furniture, or a wall the rooms ignore.
  walls = walls.filter(wl => edge.some(e => covers(e, wl) || covers(wl, e)) || Math.hypot(wl.b[0] - wl.a[0], wl.b[1] - wl.a[1]) >= 2.5)
  void k2
  // The room edges are the walls (they sit exactly where rooms end); a long seen wall no edge follows is kept as well.
  const all = [...edge, ...walls.filter(wl => !edge.some(e => covers(e, wl)) && Math.hypot(wl.b[0] - wl.a[0], wl.b[1] - wl.a[1]) >= 2.5)]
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
    // Steps: tops joined one to the next, climbing more than a metre from one end to the other.
    const climb = hs[Math.floor(hs.length * 0.95)] - hs[Math.floor(hs.length * 0.05)]
    if (climb > 1.0 && Math.max(sw, sd) >= 1.5 && Math.max(sw, sd) <= 4.5 && Math.min(sw, sd) >= 0.7 && Math.min(sw, sd) <= 1.6) {
      // Which end is higher decides which way it climbs (its front, at the bottom, faces away from the climb).
      const mid = [(x0 + x1) / 2, (y0 + y1) / 2], alongU = sw >= sd
      let lo = 0, nlo = 0, hiS = 0, nhi = 0
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) { const k = yy * W + xx; if (!topY[k]) continue; const side = alongU ? xx < mid[0] : yy < mid[1]; if (side) { lo += topY[k]; nlo++ } else { hiS += topY[k]; nhi++ } }
      const firstHigher = nlo && nhi && lo / nlo > hiS / nhi
      const turn = alongU ? (firstHigher ? 1 : 3) : (firstHigher ? 0 : 2)
      out.push({ kind: 'stairs', at: [r2(u0 + (x0 + x1 + 1) / 2 * CELL), r2(v0 + (y0 + y1 + 1) / 2 * CELL)], size: [r2(sw), r2(sd), r2(Math.max(h, climb + 0.2))], turn, a: a + 100 })
      continue
    }
    if (sw > 3.6 || sd > 3.6 || (sw > 2.6 && sd > 2.6)) continue // a ledge or clutter, not one piece of furniture
    if (a / (sw * sd) < 0.35) continue // a scatter of bits, not a solid top
    const kind = kindOf(sw, sd, h, a)
    // Only what reads clearly as furniture is kept: small or odd pieces are left out rather than drawn as boxes.
    if (!kind) continue
    out.push({ kind, at: [r2(u0 + (x0 + x1 + 1) / 2 * CELL), r2(v0 + (y0 + y1 + 1) / 2 * CELL)], size: [r2(sw), r2(sd), r2(h)], turn: 0, a })
  }
  return out.sort((p, q) => q.a - p.a).slice(0, 60).map(o => ({ kind: o.kind, at: o.at, size: o.size, turn: o.turn }))
}
function kindOf(w, d, h, a) {
  const long = Math.max(w, d), short = Math.min(w, d)
  // Tall things are cupboards until a picture says otherwise (Identify with AI tells a fridge from a wardrobe).
  if (h > 1.45) return a < 0.25 ? '' : long > 0.8 && short <= 0.6 ? 'shelf' : long >= 0.7 && short >= 0.4 ? 'cabinet' : ''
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

// show: which storey (its index), or 'all' to stack every storey.
export function build(THREE, M, { night = false, show = 'all' } = {}) {
  const g = new THREE.Group()
  g.rotation.y = -M.angle
  g.userData.model = true
  const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...o })
  const levels = M.levels?.length ? M.levels : [{ floor: M.floor }]
  levels.forEach((l, L) => {
    if (show !== 'all' && show !== L) return
    const sub = storey(THREE, M, L, { night, mat })
    sub.position.y = l.floor
    sub.userData.level = L
    g.add(sub)
  })
  return g
}
function storey(THREE, M, L, { night, mat }) {
  const g = new THREE.Group()
  const H = M.height || 2.4, T = 0.12
  const shade = m => { m.castShadow = true; m.receiveShadow = true; return m }
  const on = x => (x.level ?? 0) === L

  // Floors, room by room, and the white base under the whole house.
  const grid = M.grids?.[L]
  if (!grid?.w) return g
  const { x0, z0, cell, w, h } = grid
  const lab = unrle(grid.rle, w * h)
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
    if (!list || !on(r)) return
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

  // Walls: dark tops; each face the colour of the room it faces (a room's own wall colour, else the house's).
  const st = M.style || {}, mats = new Map()
  const paint = hex => { if (!mats.has(hex)) mats.set(hex, mat(new THREE.Color(hex).getHex())); return mats.get(hex) }
  const base = st.walls || '#f6f4f0', cap = mat(st.caps ? new THREE.Color(st.caps).getHex() : COL.cap, { roughness: 0.95 })
  const faceRoom = (u, v) => { const x = Math.floor((u - x0) / cell), y = Math.floor((v - z0) / cell); return x >= 0 && y >= 0 && x < w && y < h ? M.rooms[lab[y * w + x] - 1] : null }
  for (const wl of M.walls) {
    if (!on(wl)) continue
    const du = wl.b[0] - wl.a[0], dv = wl.b[1] - wl.a[1], len = Math.hypot(du, dv)
    if (len < 0.05) continue
    const mu = (wl.a[0] + wl.b[0]) / 2, mv = (wl.a[1] + wl.b[1]) / 2, nu = -dv / len, nv = du / len
    // The box's +z face points along (nu, nv) after its turn; −z the other way.
    const plus = faceRoom(mu + nu * 0.2, mv + nv * 0.2), minus = faceRoom(mu - nu * 0.2, mv - nv * 0.2)
    const sp = paint(plus?.walls || base), sm = paint(minus?.walls || base), ends = paint(base)
    const box = shade(new THREE.Mesh(new THREE.BoxGeometry(len + T, H, T), [ends, ends, cap, ends, sm, sp]))
    box.position.set(mu, H / 2, mv)
    box.rotation.y = -Math.atan2(dv, du)
    box.userData.wall = wl.id
    g.add(box)
  }

  // Furniture: a box sketch at once, swapped for the real model from the kit when it has loaded.
  for (const o of M.objects || []) {
    if (!on(o)) continue
    const holder = new THREE.Group()
    holder.position.set(o.at[0], 0, o.at[1])
    holder.userData.object = o.id
    const sketch = furniture(THREE, o, mat)
    sketch.rotation.y = (o.turn || 0) * Math.PI / 2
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
const PALETTE = { wood: '#c8a27c', woodDark: '#7d5a3f', carpet: '#e3dbcf', carpetDarker: '#cbbfae', carpetWhite: '#f7f4ee', metal: '#b9bdc1', metalLight: '#f1efea', metalMedium: '#73777c', metalDark: '#2f3135', _defaultMat: '#efece6', plant: '#5c8a55', glass: '#cfe0e6', lamp: '#fff1cc' }
const kitCache = new Map()
let gltf = null
function kitModel(name) {
  if (!kitCache.has(name)) kitCache.set(name, (async () => {
    gltf ||= import('/vendor/three/GLTFLoader.js').then(m => new m.GLTFLoader())
    const scene = (await (await gltf).loadAsync(`/vendor/furniture/${name}.glb`)).scene
    // Softer, matte materials so the kit sits in the same light as the walls.
    // The kit's toy colours become one calm palette: light oak, walnut, linen, off-white, charcoal.
    scene.traverse(c => {
      if (!c.isMesh) return
      c.material = [].concat(c.material).map(m0 => {
        const m = m0.clone(), want = PALETTE[m.name]
        if (want) m.color.set(want)
        m.roughness = m.name === 'glass' ? 0.1 : Math.max(0.55, m.roughness ?? 0.8)
        m.metalness = /^metal/.test(m.name) ? 0.25 : 0
        if (m.name === 'glass') { m.transparent = true; m.opacity = 0.45 }
        if (m.name === 'lamp') { m.emissive = new m.color.constructor(0xffe2a8); m.emissiveIntensity = 0.6 }
        return m
      })
      if (c.material.length === 1) c.material = c.material[0]
    })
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
  // The kit's models face +z with their width along x; turned to face the way the thing faces, its width runs across
  // that way: along u when it faces ±v (turn 0, 2), along v when it faces ±u (turn 1, 3).
  const long = turn % 2 ? D : W, deep = turn % 2 ? W : D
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
  out.rotation.y = turn * Math.PI / 2
  return out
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
  const out = {}
  const roomOf = o => roomAt(M, o.at, o.level ?? 0)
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
    const st = storeys(T), floors = st.map(f => f.floor), clears = st.map(f => f.clear), { floor } = levels(T)
    return { id: p.id, T, floors, clears, angle: mainAngle(T, floor), size: T.n }
  }).filter(p => p.size > 50)
  if (!P.length) return []
  // The scan through the most storeys goes first: its own floors are already at the right heights to each other.
  P.sort((a, b) => b.floors.length - a.floors.length || b.size - a.size)
  const C = 0.2, F = 0.05
  const first = P[0], out = [{ id: first.id, spin: deg(first.angle), x: 0, y: 0, z: 0, score: 1 }]
  const placed = [{ p: first, th: first.angle, x: 0, z: 0, y: 0 }]
  const left = P.slice(1)
  // Storeys are matched too: a scan of the basement and main floor goes where its floors meet the others' floors, not
  // with its biggest floor on theirs. Every way its storeys could sit on the storeys already placed is tried.
  const worldFloors = () => {
    const out = []
    for (const q of placed) q.p.floors.forEach((f, i) => {
      const w = out.find(w => Math.abs(w - (f + q.y)) < 0.6)
      if (w === undefined) { out.push(f + q.y); clearOf.set(+(f + q.y).toFixed(2), q.p.clears[i]) }
      // The storey's ceiling height, from whichever scan measured it.
      else if (q.p.clears[i] != null && clearAt(w) == null) clearOf.set(+w.toFixed(2), q.p.clears[i])
    })
    return out
  }
  const clearOf = new Map(), clearAt = Fw => { for (const [k, c] of clearOf) if (Math.abs(k - Fw) < 0.6 && c != null) return c; return null }
  // Two storeys are one only if their ceilings are about as high (a basement's is lower than the main floor's).
  const alike = (c1, c2) => c1 == null || c2 == null || Math.abs(c1 - c2) < 0.35
  while (left.length) {
    const cache = new Map(), at = Fw => { const k = Fw.toFixed(1); if (!cache.has(k)) cache.set(k, merge(placed, C, Fw)); return cache.get(k) }
    let best = null
    for (const p of left) for (const [fi, fp] of p.floors.entries()) for (const Fw of worldFloors()) {
      const merged = at(Fw)
      if (!merged) continue
      for (let k = 0; k < 4; k++) {
        const th = p.angle + k * Math.PI / 2, r = raster(p, th, C, fp), hit = search(merged, r)
        if (!hit) continue
        // Its other storeys must fit too, at the same place: the score is every storey it shares with what is placed.
        const y = Fw - fp
        let total = hit.score
        for (const f of p.floors) {
          if (f === fp) continue
          const W2 = worldFloors().find(w => Math.abs(w - (f + y)) < 0.6)
          if (W2 === undefined) continue
          const m2 = at(W2), h2 = m2 && search(m2, raster(p, th, C, f), [Math.round(hit.x / C), Math.round(hit.z / C)], 0)
          total += h2 ? h2.score : -raster(p, th, C, f).W.length * 0.5
        }
        if (!best || total > best.score) best = { p, th, fp, fi, Fw, ...hit, score: total }
      }
    }
    if (!best) break
    // Finer: 5 cm steps around the best 20 cm spot.
    const mf = merge(placed, F, best.Fw), rf = raster(best.p, best.th, F, best.fp)
    const near = mf && search(mf, rf, [Math.round(best.x / F), Math.round(best.z / F)], 5)
    const x = near ? near.x : best.x, z = near ? near.z : best.z
    // Its height: the average over every storey it shares with what is placed, not just the one it was matched on.
    // Where it lines up sideways can be any storey (a basement's outer walls follow the house above it); its height comes
    // from a storey whose ceiling is as high as its own, the nearest such one.
    let Fy = best.Fw
    if (!alike(best.p.clears[best.fi], clearAt(best.Fw))) {
      const ok = worldFloors().filter(w => alike(best.p.clears[best.fi], clearAt(w))).sort((a, b) => Math.abs(a - best.Fw) - Math.abs(b - best.Fw))
      if (ok.length) Fy = ok[0]
    }
    const y0 = Fy - best.fp, shared = best.p.floors.map((f, i) => { const w = worldFloors().find(w => Math.abs(w - (f + y0)) < 0.6); return w === undefined || !alike(best.p.clears[i], clearAt(w)) ? null : w - f }).filter(d => d !== null)
    const y = shared.length ? shared.reduce((a, d) => a + d, 0) / shared.length : y0
    out.push({ id: best.p.id, spin: deg(best.th), x: r2(x), y: r3(y), z: r2(z), score: Math.round(best.score) })
    placed.push({ p: best.p, th: best.th, x, z, y })
    left.splice(left.indexOf(best.p), 1)
  }
  return out
}
const deg = a => Math.round(((a * 180 / Math.PI) % 360 + 360) % 360 * 10) / 10

// A scan seen from above, turned by th (as a group's rotation.y), on a grid of C metres: its wall cells and open floor
// cells, as integer cell coordinates.
function raster(p, th, C, fl) {
  const T = p.T, c = Math.cos(th), s = Math.sin(th), wall = new Map(), floor = new Map()
  for (let i = 0; i < T.n; i++) {
    const y = T.cy[i] - fl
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
// Only the storey at world height Fw: each placed scan's own floor that sits there (null when none does).
function merge(placed, C, Fw) {
  const rs = placed.map(q => { const f = q.p.floors.find(f => Math.abs(f + q.y - Fw) < 0.6); return f === undefined ? null : { r: raster(q.p, q.th, C, f), dx: Math.round(q.x / C), dz: Math.round(q.z / C) } }).filter(Boolean)
  if (!rs.length) return null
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
export { storeys, triangles as _triangles }
