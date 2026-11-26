// House: a 3D scan of the home (a .glb from a phone's LiDAR scan), its rooms, and pins on the things in it: the TV,
// this computer, Home Assistant lights and thermostats, anything on the home network. Each pin shows what its thing is
// doing now and can turn it on or off from the map. Until a scan is added, a sample house shows how it works.
// The back end is house.mjs; three.js comes from vendor/three, served by it.
;(() => {
  const S = { scan: null, plan: { rooms: [], pins: [], names: {}, erase: [], tidy: true }, brush: 0.4, hidden: 0, erasing: false, live: {}, devices: [], paired: [], edit: false, placing: null, sel: '', msg: '', loaded: false, busy: '' }
  let view = null // { THREE, renderer, scene, camera, controls, model, el, frame }
  const css = document.createElement('style')
  css.textContent = `
.hs { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px; height: calc(100vh - 300px); min-height: 420px; }
.hs-stage { position: relative; border-radius: 22px; overflow: hidden; background: radial-gradient(120% 90% at 50% 0%, #1d2230, #0b0d12); box-shadow: inset 0 0 0 1px rgba(255,255,255,.07); }
.hs-stage canvas { display: block; width: 100%; height: 100%; outline: 0; }
.hs-stage.placing canvas { cursor: crosshair; }
.hs-bar { position: absolute; left: 14px; top: 14px; right: 14px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; pointer-events: none; }
.hs-bar > * { pointer-events: auto; }
.hs-b { height: 34px; padding: 0 14px; border: 0; border-radius: 99px; background: rgba(28,28,32,.82); color: #fff; font: 600 13.5px var(--font); cursor: pointer; backdrop-filter: blur(10px); box-shadow: inset 0 0 0 1px rgba(255,255,255,.1); }
.hs-b:hover { background: rgba(60,60,68,.9); } .hs-b.on { background: #fff; color: #000; } .hs-b[disabled] { opacity: .5; cursor: default; }
.hs-tag { margin-left: auto; padding: 6px 12px; border-radius: 99px; background: rgba(0,0,0,.45); color: rgba(255,255,255,.75); font-size: 12.5px; }
.hs-hint { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); padding: 9px 16px; border-radius: 99px; background: rgba(10,132,255,.92); color: #fff; font: 600 13.5px var(--font); white-space: nowrap; }
.hs-pins { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.hs-pin { position: absolute; transform: translate(-50%, -100%); display: flex; flex-direction: column; align-items: center; pointer-events: auto; cursor: pointer; }
.hs-pin b { display: flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 99px; background: rgba(20,21,26,.86); color: #fff; font: 600 12.5px var(--font); white-space: nowrap; box-shadow: 0 4px 14px rgba(0,0,0,.4), inset 0 0 0 1px rgba(255,255,255,.12); }
.hs-pin b i { width: 8px; height: 8px; border-radius: 50%; background: #8e8e93; }
.hs-pin.on b i { background: #30d158; box-shadow: 0 0 10px #30d158; }
.hs-pin.sel b { background: #fff; color: #000; }
.hs-pin.room b { background: rgba(10,132,255,.85); } .hs-pin.room b i { display: none; }
.hs-pin::after { content: ""; width: 2px; height: 12px; background: rgba(255,255,255,.6); }
.hs-side { display: flex; flex-direction: column; gap: 14px; overflow-y: auto; scrollbar-width: none; }
.hs-card { padding: 16px; border-radius: 20px; background: var(--fill, rgba(255,255,255,.06)); box-shadow: inset 0 0 0 1px rgba(255,255,255,.06); }
.hs-card h3 { margin: 0 0 10px; font: 700 15px var(--font); letter-spacing: -.01em; display: flex; align-items: center; justify-content: space-between; }
.hs-card h3 em { font: 500 12.5px var(--font); font-style: normal; color: var(--label-2, rgba(255,255,255,.6)); }
.hs-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-top: 1px solid rgba(255,255,255,.06); font-size: 14px; }
.hs-row:first-of-type { border-top: 0; }
.hs-row .t { flex: 1; min-width: 0; } .hs-row .t strong { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .hs-row .t span { display: block; font-size: 12.5px; color: var(--label-2, rgba(255,255,255,.6)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hs-row .d { width: 9px; height: 9px; border-radius: 50%; background: #8e8e93; flex: none; } .hs-row .d.on { background: #30d158; }
.hs-x { height: 30px; padding: 0 12px; border: 0; border-radius: 99px; background: rgba(255,255,255,.1); color: var(--label, #fff); font: 600 12.5px var(--font); cursor: pointer; white-space: nowrap; }
.hs-x:hover { background: rgba(255,255,255,.18); } .hs-x.go { background: #fff; color: #000; }
.hs-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.hs-chip { height: 30px; padding: 0 12px; border: 0; border-radius: 99px; background: rgba(10,132,255,.18); color: #64b5ff; font: 600 13px var(--font); cursor: pointer; }
.hs-empty { margin: 0; font-size: 13.5px; line-height: 1.45; color: var(--label-2, rgba(255,255,255,.6)); }
.hs-form { display: flex; flex-direction: column; gap: 10px; } .hs-form label { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; color: var(--label-2, rgba(255,255,255,.6)); }
.hs-form input, .hs-form select { height: 36px; padding: 0 10px; border: 0; border-radius: 10px; background: rgba(255,255,255,.08); color: var(--label, #fff); font: 14px var(--font); }
.hs-form .btns { display: flex; gap: 8px; justify-content: flex-end; }
.hs-name { width: 100%; height: 28px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: 600 14px var(--font); }
.hs-name:focus { background: rgba(255,255,255,.08); outline: 0; }
.hs-msg { padding: 10px 14px; border-radius: 14px; background: rgba(255,69,58,.15); color: #ff8a80; font-size: 13.5px; }
@media (max-width: 900px) { .hs { grid-template-columns: 1fr; height: auto; } .hs-stage { height: 62vh; } }
`
  document.head.append(css)

  const E = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  // A hub that is restarting answers nothing for a moment: that reads as no answer, never as a broken page.
  const api = async (p, init = {}) => {
    try { return await ask(p, init) } catch { return { status: 0, body: null } }
  }
  const ask = async (p, init = {}) => {
    const r = await fetch(p, { cache: 'no-store', ...init, headers: { 'x-hub': '1', ...(init.body && typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) } })
    let body = null
    try { body = await r.json() } catch {}
    return { status: r.status, body }
  }
  const id = p => `${p}-${Math.random().toString(36).slice(2, 8)}`
  const KIND = { tv: 'TV', pc: 'This computer', ha: 'Home Assistant', device: 'On the network', note: 'Note' }

  async function load() {
    const [h, d] = await Promise.all([api('/api/house'), api('/api/house/devices')])
    if (h.body) { S.scan = h.body.scan; S.plan = h.body.plan }
    if (d.body) { S.devices = d.body.devices || []; S.paired = d.body.paired || [] }
    S.loaded = true
    await pollLive()
  }
  async function pollLive() {
    if (!S.plan.pins.length) { S.live = {}; return }
    const r = await api('/api/house/live')
    if (r.body?.pins) S.live = r.body.pins
  }
  const savePlan = async () => { paint(); const r = await api('/api/house/plan', { method: 'POST', body: JSON.stringify(S.plan) }); if (r.body?.plan) S.plan = r.body.plan; paint(); await pollLive(); paint() }

  // ---------- the 3D view ----------
  async function mountView(el) {
    if (view?.el === el) return
    if (view) { cancelAnimationFrame(view.frame); view.renderer.dispose(); view = null }
    const THREE = await import('/vendor/three/three.module.js')
    const { OrbitControls } = await import('/vendor/three/OrbitControls.js')
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(2, devicePixelRatio))
    el.prepend(renderer.domElement)
    const scene = new THREE.Scene()
    scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.6))
    const sun = new THREE.DirectionalLight(0xffffff, 1.4); sun.position.set(6, 12, 8); scene.add(sun)
    const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 500)
    camera.position.set(9, 10, 12)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.49
    view = { THREE, renderer, scene, camera, controls, model: null, el, frame: 0, fly: null }
    renderer.domElement.addEventListener('click', onStageClick)
    await showModel()
    const tick = () => {
      if (!view || !el.isConnected) { if (view?.el === el) { renderer.dispose(); view = null } return }
      const w = el.clientWidth, h = el.clientHeight
      if (renderer.domElement.width !== Math.round(w * renderer.getPixelRatio()) || renderer.domElement.height !== Math.round(h * renderer.getPixelRatio())) { renderer.setSize(w, h, false); camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix() }
      if (view.fly) { const f = view.fly, k = Math.min(1, (performance.now() - f.t) / 700), e = 1 - (1 - k) ** 3; camera.position.lerpVectors(f.from, f.to, e); controls.target.lerpVectors(f.tFrom, f.tTo, e); if (k >= 1) view.fly = null }
      controls.update()
      renderer.render(scene, camera)
      placePins()
      view.frame = requestAnimationFrame(tick)
    }
    tick()
  }

  async function showModel() {
    const { THREE, scene } = view
    if (view.model) { scene.remove(view.model); view.model = null }
    let model
    if (S.scan) {
      try {
        const f = S.scan.format || 'glb', url = `/api/house/scan.${f}?t=${S.scan.at}`
        if (f === 'usdz') { const { USDLoader } = await import('/vendor/three/USDLoader.js'); model = await new USDLoader().loadAsync(url) }
        else if (f === 'fbx') { const { FBXLoader } = await import('/vendor/three/FBXLoader.js'); model = await new FBXLoader().loadAsync(url) }
        else { const { GLTFLoader } = await import('/vendor/three/GLTFLoader.js'); model = (await new GLTFLoader().loadAsync(url)).scene }
        model = upright(THREE, model)
      } catch (e) { S.msg = `The scan couldn’t be shown: ${e.message}`; model = sampleHouse(THREE) }
    } else model = sampleHouse(THREE)
    scene.add(model)
    view.model = model
    prepare(model)
    cleanup()
    // Fit the camera to it.
    const box = new THREE.Box3().setFromObject(model), size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3())
    const r = Math.max(size.x, size.z, 4)
    view.camera.position.set(mid.x + r * 0.7, mid.y + r * 0.9, mid.z + r * 0.9)
    view.controls.target.copy(mid)
    view.camera.near = r / 200; view.camera.far = r * 30; view.camera.updateProjectionMatrix()
  }

  // Every scan as metres with up being up: FBX often comes in centimetres; USD can have Z as up. A house is wider than it
  // is tall, so a scan that is tallest the "wrong" way is stood up; Turn in Edit fixes any that this guesses wrong.
  function upright(THREE, inner) {
    const g = new THREE.Group()
    g.add(inner)
    // Scans don't agree on which way their faces point: both sides show, so no floor goes missing from above.
    inner.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material || [])) m.side = THREE.DoubleSide })
    let box = new THREE.Box3().setFromObject(inner), size = box.getSize(new THREE.Vector3())
    if (Math.max(size.x, size.y, size.z) > 150) { inner.scale.multiplyScalar(0.01); box = new THREE.Box3().setFromObject(inner); size = box.getSize(new THREE.Vector3()) }
    const guess = size.y > 4 && size.y > size.z * 1.5 ? 3 : 0
    const turn = (S.plan.turn || 0) || guess
    inner.rotation.x = -turn * Math.PI / 2
    return g
  }
  // A simple house to try everything on before a scan is added: three rooms, a hall, furniture blocks.
  function sampleHouse(THREE) {
    const g = new THREE.Group(), floor = new THREE.MeshStandardMaterial({ color: 0x3a3f4b, roughness: .9 }), wall = new THREE.MeshStandardMaterial({ color: 0xd9dbe0, roughness: .8, transparent: true, opacity: .55 }), wood = new THREE.MeshStandardMaterial({ color: 0x8a6a4c }), dark = new THREE.MeshStandardMaterial({ color: 0x1c1d22 })
    const box = (w, h, d, x, y, z, m) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); g.add(b); return b }
    box(12, .1, 9, 0, -.05, 0, floor)
    for (const [w, d, x, z] of [[12, .12, 0, -4.5], [12, .12, 0, 4.5], [.12, 9, -6, 0], [.12, 9, 6, 0], [.12, 5, 1, -2], [5, .12, 3.5, .5], [5, .12, -3.5, 1.5]]) box(w, 2.5, d, x, 1.25, z, wall)
    box(2.2, .8, .9, -3.6, .4, -3.4, wood) // sofa
    box(1.6, .9, .08, -3.6, 1.4, -4.4, dark) // tv
    box(1.8, .5, 2, 3.6, .25, -2.6, wood) // bed
    box(1.4, .75, .7, 4.2, .375, 3.6, wood) // desk
    box(.9, .1, .9, -3.6, .95, 3, wood) // table
    g.userData.sample = true
    return g
  }

  // ---------- cleaning a scan: loose bits, and what the Eraser hid ----------
  // Each mesh keeps its whole index (userData.full) and shows only the triangles that stay; the file never changes.
  function prepare(model) {
    model.updateMatrixWorld(true)
    model.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return
      const g = o.geometry, n = g.attributes.position.count
      if (!g.index) { const a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = i; g.setIndex(new view.THREE.BufferAttribute(a, 1)) }
      o.userData.full = Uint32Array.from(g.index.array)
    })
    view.loose = null
  }
  // Pieces of the scan not joined to the rest: anything under 2.5 m across and under 2% of the scan is most likely
  // someone who walked past, or a reflection. A person standing still is joined to the floor: the Eraser is for that.
  function findLoose(model) {
    const THREE = view.THREE, keyOf = new Map(), parent = [], v = new THREE.Vector3()
    const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a] } return a }
    const join = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b }
    const meshes = []
    model.traverse(o => { if (o.isMesh && o.userData.full) meshes.push(o) })
    const ids = meshes.map(o => {
      const pos = o.geometry.attributes.position, out = new Int32Array(pos.count)
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)
        const k = `${Math.round(v.x * 100)},${Math.round(v.y * 100)},${Math.round(v.z * 100)}`
        let id = keyOf.get(k)
        if (id === undefined) { id = parent.length; parent.push(id); keyOf.set(k, id) }
        out[i] = id
      }
      return out
    })
    meshes.forEach((o, m) => { const f = o.userData.full, id = ids[m]; for (let t = 0; t < f.length; t += 3) { join(id[f[t]], id[f[t + 1]]); join(id[f[t]], id[f[t + 2]]) } })
    const count = new Map(), box = new Map()
    meshes.forEach((o, m) => {
      const f = o.userData.full, id = ids[m], pos = o.geometry.attributes.position
      for (let t = 0; t < f.length; t += 3) {
        const c = find(id[f[t]])
        count.set(c, (count.get(c) || 0) + 1)
        let b = box.get(c)
        if (!b) box.set(c, b = new THREE.Box3())
        b.expandByPoint(v.fromBufferAttribute(pos, f[t]).applyMatrix4(o.matrixWorld))
      }
    })
    const total = [...count.values()].reduce((a, b) => a + b, 0), size = new THREE.Vector3()
    const loose = new Set([...count].filter(([c, n]) => n < total * 0.02 && box.get(c).getSize(size).length() < 2.5).map(([c]) => c))
    return meshes.map((o, m) => { const f = o.userData.full, id = ids[m], out = new Uint8Array(f.length / 3); for (let t = 0; t < f.length; t += 3) out[t / 3] = loose.has(find(id[f[t]])) ? 1 : 0; return out })
  }
  function cleanup() {
    const model = view?.model
    if (!model) return
    const THREE = view.THREE, meshes = []
    model.traverse(o => { if (o.isMesh && o.userData.full) meshes.push(o) })
    const tidy = S.plan.tidy !== false && !model.userData.sample
    if (tidy && !view.loose) view.loose = findLoose(model)
    const spheres = (S.plan.erase || []).map(e => ({ c: new THREE.Vector3(...e.pos), r2: e.r * e.r }))
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
    let hidden = 0
    meshes.forEach((o, m) => {
      const f = o.userData.full, pos = o.geometry.attributes.position, keep = []
      for (let t = 0; t < f.length; t += 3) {
        if (tidy && view.loose[m][t / 3]) { hidden++; continue }
        if (spheres.length) {
          a.fromBufferAttribute(pos, f[t]); b.fromBufferAttribute(pos, f[t + 1]); c.fromBufferAttribute(pos, f[t + 2])
          a.add(b).add(c).multiplyScalar(1 / 3).applyMatrix4(o.matrixWorld)
          if (spheres.some(s => a.distanceToSquared(s.c) < s.r2)) { hidden++; continue }
        }
        keep.push(f[t], f[t + 1], f[t + 2])
      }
      o.geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(keep), 1))
      o.geometry.computeBoundingSphere()
    })
    S.hidden = hidden
  }

  function screenOf(pos) {
    const { THREE, camera, el } = view
    const v = new THREE.Vector3(...pos).project(camera)
    return v.z > 1 ? null : [(v.x + 1) / 2 * el.clientWidth, (1 - v.y) / 2 * el.clientHeight]
  }
  function placePins() {
    if (!view) return
    const box = view.el.querySelector('.hs-pins')
    if (!box) return
    for (const n of box.children) {
      const p = n.dataset.room ? S.plan.rooms.find(r => r.id === n.dataset.room) : S.plan.pins.find(x => x.id === n.dataset.pin)
      const at = p && screenOf(p.pos)
      n.style.display = at ? '' : 'none'
      if (at) n.style.transform = `translate(${at[0]}px, ${at[1]}px) translate(-50%, -100%)`
    }
  }
  function onStageClick(e) {
    if (S.erasing && view?.model) {
      const { THREE, camera, renderer } = view, r = renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster()
      ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
      const hit = ray.intersectObject(view.model, true)[0]
      if (!hit) return
      S.plan.erase = [...(S.plan.erase || []), { pos: [hit.point.x, hit.point.y, hit.point.z].map(v => Math.round(v * 1000) / 1000), r: S.brush }]
      cleanup()
      return savePlan()
    }
    if (!S.placing || !view?.model) return
    const { THREE, camera, renderer } = view, r = renderer.domElement.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
    // A room's name sits on its floor: the first surface facing up, not a wall in front of it.
    const hits = ray.intersectObject(view.model, true)
    const hit = (S.placing.kind === 'room' && hits.find(h => h.face && h.face.normal.clone().transformDirection(h.object.matrixWorld).y > 0.6)) || hits[0]
    if (!hit) return
    S.placing = { ...S.placing, pos: [hit.point.x, hit.point.y + .15, hit.point.z].map(v => Math.round(v * 1000) / 1000) }
    paint()
  }
  function flyTo(pos) {
    if (!view) return
    const { THREE, camera, controls } = view, to = new THREE.Vector3(...pos)
    const off = camera.position.clone().sub(controls.target).setLength(Math.max(3.5, Math.min(7, camera.position.distanceTo(controls.target) * .6)))
    view.fly = { t: performance.now(), from: camera.position.clone(), to: to.clone().add(off), tFrom: controls.target.clone(), tTo: to }
  }

  // ---------- doing things ----------
  async function act(pin, action, value) {
    S.busy = pin; paint()
    let r = await api('/api/house/act', { method: 'POST', body: JSON.stringify({ pin, action, value }) })
    // Home Assistant writes ask first; this click is that answer, so the page allows the one change it asked for.
    if (r.status === 428 && r.body?.id) r = await api(`/api/connections/confirm/${encodeURIComponent(r.body.id)}`, { method: 'POST', body: JSON.stringify({ allow: true }) })
    S.msg = r.status >= 400 ? (r.body?.error || 'That didn’t go through.') : ''
    setTimeout(async () => { await pollLive(); S.busy = ''; paint() }, 900)
  }
  const controlsFor = x => {
    const l = S.live[x.id] || {}, b = (a, t, v) => `<button type="button" class="hs-x${a === 'on' && !l.on || a === 'off' && l.on ? ' go' : ''}" data-hsact="${x.id}:${a}"${v !== undefined ? ` data-hsv="${v}"` : ''}${S.busy === x.id ? ' disabled' : ''}>${t}</button>`
    if (x.kind === 'tv') return l.on ? b('off', 'Turn off') : b('on', 'Turn on')
    if (x.kind === 'pc') return b('toggle', l.on ? 'Pause' : 'Play') + b('next', 'Next')
    if (x.kind === 'ha' && x.target.startsWith('climate.')) return l.level != null ? b('set', '−', Number(l.level) - 1) + b('set', '+', Number(l.level) + 1) : ''
    if (x.kind === 'ha' && !x.target.startsWith('sensor.')) return b('toggle', l.on ? 'Turn off' : 'Turn on')
    return ''
  }

  // ---------- the page ----------
  function sideHTML() {
    const P = S.plan, pl = S.placing
    const placing = pl ? `<div class="hs-card"><h3>${pl.kind === 'room' ? 'Name a room' : 'Add a pin'}</h3>${pl.pos ? `<form class="hs-form" data-hsform>
      <label>${pl.kind === 'room' ? 'Room' : 'Label'}<input name="name" required maxlength="40" value="${E(pl.name || '')}" placeholder="${pl.kind === 'room' ? 'Living room' : 'Living room TV'}"></label>
      ${pl.kind === 'room' ? '' : `<label>What is it<select name="kind">${Object.entries(KIND).map(([k, t]) => `<option value="${k}"${pl.pinKind === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Home Assistant entity (for a light, switch or thermostat)<input name="target" maxlength="120" value="${E(pl.target || '')}" placeholder="climate.hallway"></label>
      <label>In room<select name="room"><option value="">None</option>${P.rooms.map(r => `<option value="${E(r.id)}">${E(r.name)}</option>`).join('')}</select></label>`}
      <div class="btns"><button type="button" class="hs-x" data-hscancel>Cancel</button><button class="hs-x go">Save</button></div></form>` : `<p class="hs-empty">Click the spot in the house where it is.</p><div class="btns" style="margin-top:10px;text-align:right"><button type="button" class="hs-x" data-hscancel>Cancel</button></div>`}</div>` : ''
    const rooms = `<div class="hs-card"><h3>Rooms <em>${P.rooms.length || ''}</em></h3>${P.rooms.length ? `<div class="hs-chips">${P.rooms.map(r => `<button type="button" class="hs-chip" data-hsfly="${E(r.id)}">${E(r.name)}</button>`).join('')}</div>` : '<p class="hs-empty">None yet. Choose Edit, then Name a room, and click inside it.</p>'}</div>`
    const things = `<div class="hs-card"><h3>In the house <em>${P.pins.length || ''}</em></h3>${P.pins.length ? P.pins.map(x => { const l = S.live[x.id] || {}, room = P.rooms.find(r => r.id === x.room); return `<div class="hs-row"><i class="d${l.on ? ' on' : ''}"></i><div class="t" data-hspick="${x.id}"><strong>${E(x.label || KIND[x.kind])}</strong><span>${E([room?.name, l.text || KIND[x.kind]].filter(Boolean).join(' · '))}</span></div>${controlsFor(x)}${S.edit ? `<button type="button" class="hs-x" data-hsdel="${x.id}">Remove</button>` : ''}</div>` }).join('') : '<p class="hs-empty">Pin the TV, this computer, a thermostat or anything on your network where it is in the house, and control it from here or ask the Assistant.</p>'}</div>`
    const devs = `<div class="hs-card"><h3>On your network <em>${S.devices.length || ''}</em></h3>${S.devices.length ? S.devices.map(d => `<div class="hs-row"><i class="d on"></i><div class="t">${d.mac ? `<input class="hs-name" data-hsname="${d.mac}" value="${E(S.plan.names[d.mac] || d.name || '')}" placeholder="${d.kind === 'private' ? 'A phone or laptop' : 'Unnamed device'}" aria-label="Name for ${E(d.ip)}">` : `<strong>${E(d.name)}</strong>`}<span>${E(d.ip)}${d.mac ? ` · ${d.mac}` : ''}</span></div>${d.mac && !S.plan.pins.some(x => x.target === d.mac) ? `<button type="button" class="hs-x" data-hspindev="${d.mac}">Pin</button>` : ''}</div>`).join('') : '<p class="hs-empty">Looking…</p>'}</div>`
    return (S.msg ? `<div class="hs-msg">${E(S.msg)}</div>` : '') + placing + rooms + things + devs
  }
  function pinsHTML() {
    return S.plan.rooms.map(r => `<div class="hs-pin room" data-room="${E(r.id)}"><b>${E(r.name)}</b></div>`).join('')
      + S.plan.pins.map(x => { const l = S.live[x.id] || {}; return `<div class="hs-pin${l.on ? ' on' : ''}${S.sel === x.id ? ' sel' : ''}" data-pin="${E(x.id)}"><b><i></i>${E(x.label || KIND[x.kind])}</b></div>` }).join('')
  }
  function paint() {
    const root = document.querySelector('.hs')
    if (!root) return
    root.querySelector('.hs-side').innerHTML = sideHTML()
    root.querySelector('.hs-pins').innerHTML = pinsHTML()
    root.querySelector('.hs-stage').classList.toggle('placing', !!S.placing && !S.placing.pos)
    root.querySelector('.hs-bar').innerHTML = barHTML()
    root.querySelector('.hs-hint')?.remove()
    if (S.placing && !S.placing.pos) root.querySelector('.hs-stage').insertAdjacentHTML('beforeend', '<div class="hs-hint">Click where it is in the house</div>')
    else if (S.erasing) root.querySelector('.hs-stage').insertAdjacentHTML('beforeend', '<div class="hs-hint">Click on a person, or anything else, to hide it</div>')
    root.querySelector('.hs-stage').classList.toggle('placing', !!S.erasing || (!!S.placing && !S.placing.pos))
    placePins()
  }
  const barHTML = () => `<button type="button" class="hs-b" data-hsupload>${S.scan ? 'Replace scan' : 'Add your scan'}</button>`
    + `<button type="button" class="hs-b${S.edit ? ' on' : ''}" data-hsedit>${S.edit ? 'Done' : 'Edit'}</button>`
    + (S.edit ? `<button type="button" class="hs-b" data-hsplace="room">Name a room</button><button type="button" class="hs-b" data-hsplace="pin">Add a pin</button><button type="button" class="hs-b${S.erasing ? ' on' : ''}" data-hserase>Eraser</button>` : '')
    + (S.edit && S.erasing ? `<label class="hs-b" style="display:flex;align-items:center;gap:8px">Size<input type="range" min="0.1" max="1.5" step="0.05" value="${S.brush}" data-hsbrush style="width:90px"></label><button type="button" class="hs-b" data-hsundo${(S.plan.erase || []).length ? '' : ' disabled'}>Undo</button><button type="button" class="hs-b" data-hsreset${(S.plan.erase || []).length ? '' : ' disabled'}>Show all</button>` : '')
    + (S.edit && S.scan ? '<button type="button" class="hs-b" data-hsturn title="Turn the scan a quarter turn if it lies on its side">Turn</button>' : '')
    + (S.edit && S.scan ? `<button type="button" class="hs-b${S.plan.tidy !== false ? ' on' : ''}" data-hstidy title="Hide loose bits that float apart from the house, like someone walking past">Tidy ${S.plan.tidy !== false ? 'on' : 'off'}</button>` : '')
    + `<span class="hs-tag">${S.scan ? `${E(S.scan.name)} · ${Math.round(S.scan.size / 2 ** 20)} MB${S.hidden ? ` · ${S.hidden.toLocaleString()} bits hidden` : ''}` : 'Sample house: add your own scan (.glb, .usdz or .fbx)'}</span>`
    + '<input type="file" accept=".glb,.usdz,.fbx,model/gltf-binary,model/vnd.usdz+zip" hidden data-hsfile>'

  async function upload(file) {
    if (!file) return
    S.msg = ''; S.busy = 'upload'
    const tag = document.querySelector('.hs-tag'); if (tag) tag.textContent = `Adding ${file.name}…`
    const r = await fetch('/api/house/scan', { method: 'PUT', headers: { 'x-hub': '1', 'x-name': encodeURIComponent(file.name) }, body: file })
    let b = null; try { b = await r.json() } catch {}
    S.busy = ''
    if (!r.ok) { S.msg = b?.error || 'The scan couldn’t be added.'; return paint() }
    S.scan = b.scan
    if (view) await showModel()
    paint()
  }

  document.addEventListener('click', e => {
    const root = e.target.closest?.('.hs')
    if (!root) return
    const t = e.target.closest('[data-hsturn],[data-hserase],[data-hsundo],[data-hsreset],[data-hstidy],[data-hsupload],[data-hsedit],[data-hsplace],[data-hscancel],[data-hsfly],[data-hspick],[data-hsact],[data-hsdel],[data-hspindev],.hs-pin')
    if (!t) return
    if (t.matches('[data-hsturn]')) { S.plan.turn = ((S.plan.turn || 0) + 1) % 4; return savePlan().then(() => view && showModel()).then(paint) }
    if (t.matches('[data-hserase]')) { S.erasing = !S.erasing; S.placing = null; return paint() }
    if (t.matches('[data-hsundo]')) { S.plan.erase = (S.plan.erase || []).slice(0, -1); cleanup(); return savePlan() }
    if (t.matches('[data-hsreset]')) { S.plan.erase = []; cleanup(); return savePlan() }
    if (t.matches('[data-hstidy]')) { S.plan.tidy = S.plan.tidy === false; cleanup(); return savePlan() }
    if (t.matches('[data-hsupload]')) return root.querySelector('[data-hsfile]').click()
    if (t.matches('[data-hsedit]')) { S.edit = !S.edit; S.placing = null; S.erasing = false; return paint() }
    if (t.matches('[data-hsplace]')) { S.placing = { kind: t.dataset.hsplace }; S.erasing = false; return paint() }
    if (t.matches('[data-hscancel]')) { S.placing = null; return paint() }
    if (t.matches('[data-hsfly]')) { const r = S.plan.rooms.find(x => x.id === t.dataset.hsfly); if (r) flyTo(r.pos); return }
    if (t.matches('[data-hspick]') || t.matches('.hs-pin')) {
      const pid = t.dataset.hspick || t.dataset.pin, rid = t.dataset.room
      const p = pid ? S.plan.pins.find(x => x.id === pid) : S.plan.rooms.find(x => x.id === rid)
      if (p) { S.sel = pid || ''; flyTo(p.pos); paint() }
      return
    }
    if (t.matches('[data-hsact]')) { const [pin, a] = t.dataset.hsact.split(':'); return act(pin, a, t.dataset.hsv) }
    if (t.matches('[data-hsdel]')) { S.plan.pins = S.plan.pins.filter(x => x.id !== t.dataset.hsdel); return savePlan() }
    if (t.matches('[data-hspindev]')) { const mac = t.dataset.hspindev, d = S.devices.find(x => x.mac === mac); S.edit = true; S.placing = { kind: 'pin', pinKind: 'device', target: mac, name: S.plan.names[mac] || d?.name || '' }; return paint() }
  })
  document.addEventListener('change', e => {
    if (e.target.matches?.('.hs [data-hsfile]')) upload(e.target.files[0])
    if (e.target.matches?.('.hs [data-hsbrush]')) S.brush = Number(e.target.value) || 0.4
    if (e.target.matches?.('.hs [data-hsname]')) { const v = e.target.value.trim(); if (v) S.plan.names[e.target.dataset.hsname] = v; else delete S.plan.names[e.target.dataset.hsname]; savePlan() }
  })
  document.addEventListener('submit', e => {
    if (!e.target.matches?.('.hs [data-hsform]')) return
    e.preventDefault()
    const f = new FormData(e.target), pl = S.placing
    if (!pl?.pos) return
    if (pl.kind === 'room') S.plan.rooms.push({ id: id('room'), name: String(f.get('name')).trim(), pos: pl.pos })
    else {
      const kind = String(f.get('kind') || 'note')
      S.plan.pins.push({ id: id('pin'), label: String(f.get('name')).trim(), kind, target: kind === 'ha' ? String(f.get('target') || '').trim() : kind === 'device' ? pl.target || '' : '', room: String(f.get('room') || ''), pos: pl.pos })
    }
    S.placing = null
    savePlan()
  })
  // Files dropped on the stage.
  document.addEventListener('dragover', e => { if (e.target.closest?.('.hs-stage')) e.preventDefault() })
  document.addEventListener('drop', e => { if (!e.target.closest?.('.hs-stage')) return; e.preventDefault(); upload(e.dataTransfer.files[0]) })

  let liveTimer = 0
  ;(window.TABS ||= {}).house = {
    title: 'House',
    persistent: true,
    render() {
      setTimeout(async () => {
        const stage = document.querySelector('.hs-stage')
        if (!stage) return
        if (!S.loaded) await load()
        paint()
        mountView(stage).catch(e => { S.msg = `3D isn’t available here: ${e.message}`; paint() })
        clearInterval(liveTimer)
        liveTimer = setInterval(async () => { if (!document.querySelector('.hs')) return clearInterval(liveTimer); await pollLive(); if (!S.placing) paint() }, 5000)
      })
      return `<div class="hs"><div class="hs-stage"><div class="hs-pins"></div><div class="hs-bar"></div></div><div class="hs-side"></div></div>`
    },
    refresh() {},
    async load(force) { if (force || !S.loaded) await load() },
    ago: () => '',
  }
})()
