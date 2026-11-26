// House: the home in 3D, from phone LiDAR scans (.usdz, .fbx or .glb; several, one per part of the home, lined up here),
// its rooms, and pins on the things in it: the TV, this computer, Home Assistant lights and thermostats, anything on the
// home network. Each pin shows what its thing is doing now and can turn it on or off from the map.
// From the scans LocalHub reads a model of the home (walls, rooms, furniture; house-model.js) and draws it the same clean
// way every time; the Assistant reads and changes that model too. Until a scan is added, a sample house shows how it works.
// The back end is house.mjs; three.js comes from vendor/three, served by it.
;(() => {
  const S = {
    part: 'map', look: 'model', roof: false, scans: [], plan: { rooms: [], pins: [], names: {}, erase: [], tidy: true }, brush: 0.4, hidden: 0, erasing: false,
    live: {}, devices: [], paired: [], edit: false, placing: null, sel: '', pick: null, msg: '', loaded: false, busy: '', step: 0.1, making: false,
  }
  let view = null // { THREE, renderer, scene, camera, controls, model (the scans), drawn (the model), el, frame }
  let MOD = null // house-model.js
  const css = document.createElement('style')
  css.textContent = `
.hs-parts { display: inline-flex; gap: 2px; padding: 3px; margin: 0 0 14px; border-radius: 99px; background: var(--fill, rgba(255,255,255,.08)); }
.hs-parts button { height: 32px; padding: 0 16px; border: 0; border-radius: 99px; background: none; color: var(--label-2, rgba(255,255,255,.7)); font: 600 14px var(--font); cursor: pointer; }
.hs-parts button.on { background: var(--label, #fff); color: var(--bg, #000); }
.hs[hidden], .hs-things[hidden] { display: none; }
.hs { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px; height: calc(100vh - 190px); min-height: 420px; }
.hs-stage { position: relative; border-radius: 22px; overflow: hidden; background: radial-gradient(120% 90% at 50% 0%, #1d2230, #0b0d12); box-shadow: inset 0 0 0 1px rgba(255,255,255,.07); transition: background .3s; }
.hs-stage.paper { background: radial-gradient(120% 100% at 50% 20%, #f4f2ee, #e2ded7); }
.hs-stage.dusk { background: radial-gradient(120% 100% at 50% 15%, #2b2e36, #121318 70%); }
.dusk .hs-pin.label b { color: rgba(255,255,255,.78); text-shadow: 0 1px 6px rgba(0,0,0,.7); } .dusk .hs-pin.label.guess b { color: rgba(255,255,255,.45); }
.hs-swatches { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.hs-sw { width: 26px; height: 26px; border-radius: 50%; border: 0; cursor: pointer; box-shadow: inset 0 0 0 1px rgba(0,0,0,.25); }
.hs-sw.on { outline: 2px solid #0a84ff; outline-offset: 2px; }
.hs-swatches input[type=color] { width: 30px; height: 28px; border: 0; padding: 0; background: none; cursor: pointer; }
.hs-stage canvas { display: block; width: 100%; height: 100%; outline: 0; }
.hs-stage.placing canvas { cursor: crosshair; }
.hs-bar { position: absolute; left: 14px; top: 14px; right: 14px; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; pointer-events: none; z-index: 2; }
.hs-bar > * { pointer-events: auto; }
.hs-b { height: 34px; padding: 0 14px; border: 0; border-radius: 99px; background: rgba(28,28,32,.82); color: #fff; font: 600 13.5px var(--font); cursor: pointer; backdrop-filter: blur(10px); box-shadow: inset 0 0 0 1px rgba(255,255,255,.1); }
.hs-b:hover { background: rgba(60,60,68,.9); } .hs-b.on { background: #fff; color: #000; } .hs-b[disabled] { opacity: .5; cursor: default; }
.paper .hs-b { background: rgba(255,255,255,.92); color: #1c1c1e; box-shadow: 0 2px 10px rgba(0,0,0,.08), inset 0 0 0 1px rgba(0,0,0,.06); }
.paper .hs-b:hover { background: #fff; } .paper .hs-b.on { background: #1c1c1e; color: #fff; }
.hs-seg { display: flex; padding: 3px; border-radius: 99px; background: rgba(28,28,32,.82); box-shadow: inset 0 0 0 1px rgba(255,255,255,.1); }
.hs-seg button { height: 28px; padding: 0 12px; border: 0; border-radius: 99px; background: none; color: rgba(255,255,255,.75); font: 600 13px var(--font); cursor: pointer; }
.hs-seg button.on { background: #fff; color: #000; }
.paper .hs-seg { background: rgba(255,255,255,.92); box-shadow: 0 2px 10px rgba(0,0,0,.08), inset 0 0 0 1px rgba(0,0,0,.06); } .paper .hs-seg button { color: #555; } .paper .hs-seg button.on { background: #1c1c1e; color: #fff; }
.hs-tag { margin-left: auto; padding: 6px 12px; border-radius: 99px; background: rgba(0,0,0,.45); color: rgba(255,255,255,.75); font-size: 12.5px; }
.paper .hs-tag { background: rgba(255,255,255,.85); color: #555; }
.hs-hint { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); padding: 9px 16px; border-radius: 99px; background: rgba(10,132,255,.92); color: #fff; font: 600 13.5px var(--font); white-space: nowrap; z-index: 2; }
.hs-pins { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.hs-pin { position: absolute; left: 0; top: 0; display: flex; flex-direction: column; align-items: center; pointer-events: auto; cursor: pointer; }
.hs-pin b { display: flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 99px; background: rgba(20,21,26,.86); color: #fff; font: 600 12.5px var(--font); white-space: nowrap; box-shadow: 0 4px 14px rgba(0,0,0,.4), inset 0 0 0 1px rgba(255,255,255,.12); }
.hs-pin b i { width: 8px; height: 8px; border-radius: 50%; background: #8e8e93; }
.hs-pin.on b i { background: #30d158; box-shadow: 0 0 10px #30d158; }
.hs-pin.sel b { background: #fff; color: #000; }
.hs-pin.room b { background: rgba(10,132,255,.85); } .hs-pin.room b i { display: none; }
.hs-pin::after { content: ""; width: 2px; height: 12px; background: rgba(255,255,255,.6); }
.paper .hs-pin b { background: #fff; color: #1c1c1e; box-shadow: 0 3px 10px rgba(0,0,0,.14); font-size: 12px; padding: 4px 9px; }
.paper .hs-pin.on b i { background: #2fb457; box-shadow: none; } .paper .hs-pin.sel b { background: #1c1c1e; color: #fff; }
.paper .hs-pin::after { background: rgba(0,0,0,.35); height: 10px; width: 1.5px; }
.hs-pin.label { cursor: default; } .hs-pin.label::after { display: none; }
.hs-pin.label b { background: none !important; box-shadow: none !important; padding: 0; color: rgba(60,58,55,.82); font: 700 11.5px var(--font); letter-spacing: .12em; text-transform: uppercase; text-shadow: 0 1px 0 rgba(255,255,255,.6); }
.hs-pin.label.guess b { color: rgba(60,58,55,.5); font-style: italic; }
.hs-pin.label.picked b { color: #0a84ff; }
.hs-side { display: flex; flex-direction: column; gap: 14px; overflow-y: auto; scrollbar-width: none; }
.hs-card { padding: 16px; border-radius: 20px; background: var(--fill, rgba(255,255,255,.06)); box-shadow: inset 0 0 0 1px rgba(255,255,255,.06); }
.hs-card h3 { margin: 0 0 10px; font: 700 15px var(--font); letter-spacing: -.01em; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.hs-card h3 em { font: 500 12.5px var(--font); font-style: normal; color: var(--label-2, rgba(255,255,255,.6)); }
.hs-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-top: 1px solid rgba(255,255,255,.06); font-size: 14px; }
.hs-row:first-of-type { border-top: 0; }
.hs-row .t { flex: 1; min-width: 0; } .hs-row .t strong { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .hs-row .t span { display: block; font-size: 12.5px; color: var(--label-2, rgba(255,255,255,.6)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hs-row .d { width: 9px; height: 9px; border-radius: 50%; background: #8e8e93; flex: none; } .hs-row .d.on { background: #30d158; }
.hs-x { height: 30px; padding: 0 12px; border: 0; border-radius: 99px; background: rgba(255,255,255,.1); color: var(--label, #fff); font: 600 12.5px var(--font); cursor: pointer; white-space: nowrap; }
.hs-x:hover { background: rgba(255,255,255,.18); } .hs-x.go { background: #fff; color: #000; } .hs-x[disabled] { opacity: .45; cursor: default; }
.hs-x.sq { width: 30px; padding: 0; }
.hs-nudge { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.hs-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.hs-chip { height: 30px; padding: 0 12px; border: 0; border-radius: 99px; background: rgba(10,132,255,.18); color: #64b5ff; font: 600 13px var(--font); cursor: pointer; }
.hs-empty { margin: 0; font-size: 13.5px; line-height: 1.45; color: var(--label-2, rgba(255,255,255,.6)); }
.hs-form { display: flex; flex-direction: column; gap: 10px; } .hs-form label { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; color: var(--label-2, rgba(255,255,255,.6)); }
.hs-form input, .hs-form select, .hs-sel { height: 36px; padding: 0 10px; border: 0; border-radius: 10px; background: rgba(255,255,255,.08); color: var(--label, #fff); font: 14px var(--font); }
.hs-sel { height: 30px; font-size: 13px; padding: 0 6px; }
.hs-sel option, .hs-form option { color: #000; }
.hs-form .btns { display: flex; gap: 8px; justify-content: flex-end; }
.hs-name { width: 100%; height: 28px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: 600 14px var(--font); }
.hs-name:focus { background: rgba(255,255,255,.08); outline: 0; }
.hs-msg { padding: 10px 14px; border-radius: 14px; background: rgba(255,69,58,.15); color: #ff8a80; font-size: 13.5px; }
.hs-note { padding: 10px 14px; border-radius: 14px; background: rgba(10,132,255,.14); color: #8cc4ff; font-size: 13.5px; line-height: 1.4; }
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
  const KIND = { tv: 'TV', pc: 'This computer', smart: 'Smart thing', ha: 'Home Assistant', device: 'On the network', note: 'Note' }
  const THING = { sofa: 'Sofa', sectional: 'Corner sofa', armchair: 'Armchair', bed: 'Bed', table: 'Table', coffeetable: 'Coffee table', desk: 'Desk', chair: 'Chair', stool: 'Bar stool', counter: 'Counter', stove: 'Stove', sink: 'Kitchen sink', fridge: 'Fridge', cabinet: 'Cabinet', dresser: 'Dresser', nightstand: 'Nightstand', shelf: 'Shelves', tv: 'TV', monitor: 'Monitor', speaker: 'Speaker', toilet: 'Toilet', bath: 'Bath', shower: 'Shower', basin: 'Basin', washer: 'Washer', dryer: 'Dryer', plant: 'Plant', lamp: 'Lamp', rug: 'Rug', stairs: 'Stairs', box: 'Something' }
  const FLOOR = { wood: 'Wood', tile: 'Tiles', stone: 'Stone', carpet: 'Carpet', concrete: 'Concrete' }
  const modelLook = () => S.look === 'model' && !!S.plan.model
  // The storey shown: one by its index, or 'all' stacked. The main floor first.
  const shownLevel = () => { const M = S.plan.model; if (!M) return 'all'; const n = M.levels?.length || 1; return S.level === 'all' || (Number.isInteger(S.level) && S.level < n) ? S.level : (M.main || 0) }
  const onShown = x => { const l = shownLevel(); return l === 'all' || (x.level ?? 0) === l }
  const floorOf = (M, level) => M.levels?.[level ?? M.main ?? 0]?.floor ?? M.floor
  // The model is drawn light or dark: as its style says, or like the hub around it.
  const night = () => {
    const t = S.plan.model?.style?.theme || 'auto'
    if (t !== 'auto') return t === 'dark'
    const d = document.documentElement.dataset.theme
    return d ? d === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
  }
  const roomName = r => r.name || (MOD && S.plan.model ? MOD.guessName(S.plan.model, r) : '') || ''

  async function load() {
    const [h, d, sm, all] = await Promise.all([api('/api/house'), api('/api/house/devices'), api('/api/smart'), api('/api/devices')])
    S.smart = sm.body?.things || []
    // One device list, the Devices tab's: its names, every network a device is on.
    S.every = (all.body?.devices || []).filter(x => !x.hidden)
    if (h.body) { S.scans = h.body.scans || []; S.plan = h.body.plan }
    if (d.body) { S.devices = d.body.devices || []; S.paired = d.body.paired || [] }
    S.loaded = true
    await pollLive()
  }
  async function pollLive() {
    if (!S.plan.pins.length) { S.live = {}; return }
    const r = await api('/api/house/live')
    if (r.body?.pins) S.live = r.body.pins
  }
  // The model room a spot in the world is in (for a pin placed on the map), or ''.
  const devName = d => d.name || d.own || { phone: 'A phone', tablet: 'A tablet', computer: 'A computer', router: 'Router', tv: 'A TV' }[d.kind] || 'Unnamed device'
  const roomAtPos = pos => {
    const M = S.plan.model
    if (!M || !MOD) return ''
    const c = Math.cos(M.angle), s = Math.sin(M.angle), u = pos[0] * c + pos[2] * s, v = -pos[0] * s + pos[2] * c
    let level = 0
    ;(M.levels || []).forEach((l, i) => { if (pos[1] >= l.floor - 0.3) level = i })
    return MOD.roomAt(M, [u, v], level)?.id || ''
  }
  const savePlan = async () => { paint(); const r = await api('/api/house/plan', { method: 'POST', body: JSON.stringify(S.plan) }); if (r.body?.plan) S.plan = r.body.plan; paint(); await pollLive(); paint() }

  // ---------- the 3D view ----------
  async function mountView(el) {
    if (view?.el === el) return
    if (view) { cancelAnimationFrame(view.frame); view.renderer.dispose(); view = null }
    const THREE = await import('/vendor/three/three.module.js')
    const { OrbitControls } = await import('/vendor/three/OrbitControls.js')
    MOD = await import('/api/house/model.js')
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.localClippingEnabled = true
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05
    renderer.setPixelRatio(Math.min(2, devicePixelRatio))
    el.prepend(renderer.domElement)
    const scene = new THREE.Scene()
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8580, 1.5); scene.add(hemi)
    const sun = new THREE.DirectionalLight(0xfff6ea, 2.2); sun.position.set(-6, 14, 9); sun.castShadow = true
    sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02; sun.shadow.radius = 4
    scene.add(sun, sun.target)
    const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 500)
    camera.position.set(9, 10, 12)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.47
    view = { THREE, renderer, scene, camera, controls, sun, hemi, model: null, drawn: null, el, frame: 0, fly: null }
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

  // Every scan, each in its own group placed where it was lined up; then the drawn model, if there is one.
  async function showModel() {
    const { THREE, scene } = view
    if (view.model) { scene.remove(view.model); view.model = null }
    let model
    if (S.scans.length) {
      model = new THREE.Group()
      for (const s of S.scans) {
        try {
          const url = `/api/house/scan/${s.id}.${s.format}?t=${s.at}`
          let inner
          if (s.format === 'usdz') { const { USDLoader } = await import('/vendor/three/USDLoader.js'); inner = await new USDLoader().loadAsync(url) }
          else if (s.format === 'fbx') { const { FBXLoader } = await import('/vendor/three/FBXLoader.js'); inner = await new FBXLoader().loadAsync(url) }
          else { const { GLTFLoader } = await import('/vendor/three/GLTFLoader.js'); inner = (await new GLTFLoader().loadAsync(url)).scene }
          const g = upright(THREE, inner)
          g.userData.scan = s.id
          place(g, s)
          model.add(g)
        } catch (e) { S.msg = `${s.name} couldn’t be shown: ${e.message}` }
      }
      if (!model.children.length) model = sampleHouse(THREE)
    } else model = sampleHouse(THREE)
    scene.add(model)
    view.model = model
    prepare(model)
    cleanup()
    cut()
    drawModel()
    fit()
  }
  const place = (g, s) => { g.position.set(s.x || 0, s.y || 0, s.z || 0); g.rotation.y = (s.spin || 0) * Math.PI / 180; g.updateMatrixWorld(true) }

  function drawModel() {
    if (!view?.model) return
    const { THREE, scene } = view
    if (view.drawn) { scene.remove(view.drawn); view.drawn.traverse(o => { if (o.isMesh) { o.geometry.dispose() } }); view.drawn = null }
    const on = modelLook()
    const dark = on && night()
    if (on) { view.drawn = MOD.build(THREE, S.plan.model, { night: dark, show: shownLevel() }); scene.add(view.drawn) }
    view.model.visible = !on
    view.el.classList.toggle('paper', on && !dark); view.el.classList.toggle('dusk', dark)
    view.hemi.intensity = dark ? 0.9 : on ? 1.5 : 1.6
    view.sun.intensity = dark ? 1.6 : 2.2
    // The sun's shadows cover the house.
    const box = new THREE.Box3().setFromObject(on ? view.drawn : view.model), mid = box.getCenter(new THREE.Vector3()), r = Math.max(4, box.getSize(new THREE.Vector3()).length() / 2)
    const sh = view.sun.shadow.camera
    sh.left = -r; sh.right = r; sh.top = r; sh.bottom = -r; sh.near = 0.5; sh.far = r * 6; sh.updateProjectionMatrix()
    view.sun.position.copy(mid).add(new THREE.Vector3(-0.45, 1, 0.6).setLength(r * 2.5))
    view.sun.target.position.copy(mid)
  }
  // Straight down from above: the plan view, for lining scans up and reading the layout.
  function fromAbove() {
    const { THREE, camera, controls } = view
    const box = new THREE.Box3().setFromObject(modelLook() ? view.drawn : view.model), mid = box.getCenter(new THREE.Vector3())
    const reach = box.getBoundingSphere(new THREE.Sphere()).radius / Math.sin(camera.fov * Math.PI / 360) * 0.75
    view.fly = { t: performance.now(), from: camera.position.clone(), to: mid.clone().add(new THREE.Vector3(0, reach, 0.01)), tFrom: controls.target.clone(), tTo: mid }
  }
  function fit() {
    const { THREE } = view
    const box = new THREE.Box3().setFromObject(modelLook() ? view.drawn : view.model), size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3())
    const r = Math.max(size.x, size.z, 4)
    // Far enough that the whole house fits, looking down at about 50°, from the front right.
    const reach = box.getBoundingSphere(new THREE.Sphere()).radius / Math.sin(view.camera.fov * Math.PI / 360) * 0.72
    view.camera.position.copy(mid).add(new THREE.Vector3(0.45, 1.25, 0.8).setLength(reach))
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
    model.updateMatrixWorld(true)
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

  // The dollhouse cut: everything above head height is hidden, so the rooms are seen from above, not their ceilings.
  // Roof in the bar puts it back. Head height is 1.9 m over the scans' lowest floor.
  const visibleHit = h => { const c = [].concat(h.object.material || [])[0]?.clippingPlanes?.[0]; return !c || c.distanceToPoint(h.point) >= 0 }
  function cut() {
    const model = view?.model
    if (!model || model.userData.sample) return
    const THREE = view.THREE, box = new THREE.Box3().setFromObject(model)
    const y = Math.min(box.max.y - 0.05, box.min.y + 1.9)
    const plane = S.roof ? null : [new THREE.Plane(new THREE.Vector3(0, -1, 0), y)]
    model.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material || [])) { m.clippingPlanes = plane; m.needsUpdate = true } })
  }

  // ---------- the model ----------
  // Read walls, rooms and furniture from the scans as they are now (lined up, tidied, erased), keep names from before.
  async function makeModel() {
    if (!view?.model || view.model.userData.sample) return
    S.making = true; S.msg = ''; paint()
    await new Promise(r => setTimeout(r, 30))
    try {
      const meshes = []
      view.model.updateMatrixWorld(true)
      view.model.traverse(o => { if (o.isMesh && o.geometry?.index) meshes.push(o) })
      const M = MOD.analyse(view.THREE, meshes, S.plan.model)
      // Rooms named by hand before there was a model give their names to the room they are in.
      const c = Math.cos(M.angle), s = Math.sin(M.angle)
      for (const r of S.plan.rooms) {
        const u = r.pos[0] * c + r.pos[2] * s, v = -r.pos[0] * s + r.pos[2] * c
        const hit = MOD.roomAt(M, [u, v], nearestLevel(M, r.pos[1]))
        if (hit && !hit.name) hit.name = r.name
      }
      for (const r of M.rooms) if (/bath|shower|toilet|wc|laundry|kitchen|utility|mud/i.test(r.name || MOD.guessName(M, r))) r.floor = 'tile'
      for (const p of S.plan.pins) {
        if (!p.obj) continue
        const [u, v] = toModel(M, { x: p.pos[0], z: p.pos[2] })
        const o = M.objects.find(o => Math.abs(o.at[0] - u) <= o.size[0] / 2 + 0.2 && Math.abs(o.at[1] - v) <= o.size[1] / 2 + 0.2)
        if (o && (o.level ?? 0) === nearestLevel(M, p.pos[1]) && !S.plan.pins.some(q => q !== p && q.obj === o.id)) { p.obj = o.id; o.label = p.label } else delete p.obj
      }
      S.plan.model = { ...M, at: Date.now() }
      S.look = 'model'
      await savePlan()
      drawModel(); fit()
    } catch (e) { S.msg = `The model couldn’t be made: ${e.message}` }
    S.making = false
    paint()
  }
  // ---------- what things are, from pictures of the scans ----------
  // Each room is photographed from straight above and each piece of furniture from above at an angle, from the textured
  // scans with the ceiling cut away; the Assistant's model (ChatGPT, through the hub) says what each room is and what
  // each piece is, and points out furniture the shapes alone missed (a TV on a wall, a toilet). Names given by hand stay.
  const KIND_HEIGHT = { sofa: 0.85, sectional: 0.85, armchair: 0.85, bed: 0.6, table: 0.75, coffeetable: 0.45, desk: 0.75, chair: 0.9, stool: 0.75, counter: 0.92, stove: 0.92, sink: 0.92, fridge: 1.8, cabinet: 1.1, dresser: 1.0, nightstand: 0.55, shelf: 1.8, tv: 1.1, monitor: 0.45, speaker: 0.9, toilet: 0.8, bath: 0.6, shower: 2.0, basin: 0.9, washer: 0.9, dryer: 0.9, plant: 1.0, lamp: 1.5, rug: 0.02, stairs: 2.4, box: 0.5 }
  function snapshot(cam, w, h, draw) {
    const { THREE, renderer, scene } = view
    const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4 })
    const before = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha()
    renderer.setRenderTarget(rt); renderer.setClearColor(0x8a8a8a, 1); renderer.clear()
    renderer.render(scene, cam)
    const px = new Uint8Array(w * h * 4)
    renderer.readRenderTargetPixels(rt, 0, 0, w, h, px)
    renderer.setRenderTarget(null); renderer.setClearColor(before, alpha)
    rt.dispose()
    const c = document.createElement('canvas'); c.width = w; c.height = h
    const ctx = c.getContext('2d'), img = ctx.createImageData(w, h)
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4)
    ctx.putImageData(img, 0, 0)
    if (draw) draw(ctx)
    return c.toDataURL('image/jpeg', 0.85)
  }
  async function identifyAll() {
    const M = S.plan.model
    if (!M || !view?.model || view.model.userData.sample) return
    S.making = true; S.msg = ''; S.note = 'Taking pictures of each room and each piece of furniture…'; paint()
    await new Promise(r => setTimeout(r, 30))
    const { THREE } = view
    const wasDrawn = view.drawn?.visible, wasModel = view.model.visible
    // The scans, cut at 1.8 m over the model's floor, alone in the picture.
    const cutPlane = [new THREE.Plane(new THREE.Vector3(0, -1, 0), M.floor + 1.8)]
    const cutAt = level => { cutPlane[0].constant = floorOf(M, level) + 1.8 }
    const keepPlanes = []
    view.model.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) { keepPlanes.push([m, m.clippingPlanes]); m.clippingPlanes = cutPlane; m.needsUpdate = true } })
    if (view.drawn) view.drawn.visible = false
    view.model.visible = true
    const rooms = [], cams = {}, objects = [], plans = [], frames = {}
    try {
      const bounds = M.rooms.map(() => [Infinity, Infinity, -Infinity, -Infinity])
      for (const g of M.grids || []) {
        const lab = MOD.unrle(g.rle, g.w * g.h)
        for (let i = 0; i < lab.length; i++) { const l = lab[i]; if (!l || !bounds[l - 1]) continue; const x = i % g.w, y = (i - x) / g.w, b = bounds[l - 1]; b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x + 1); b[3] = Math.max(b[3], y + 1) }
      }
      const c = Math.cos(M.angle), sn = Math.sin(M.angle)
      M.rooms.forEach((r, i) => {
        const b = bounds[i], g = M.grids[r.level ?? 0]
        if (!Number.isFinite(b[0]) || !g) return
        cutAt(r.level)
        const fl = floorOf(M, r.level)
        const u0 = g.x0 + b[0] * g.cell - 0.3, u1 = g.x0 + b[2] * g.cell + 0.3, v0 = g.z0 + b[1] * g.cell - 0.3, v1 = g.z0 + b[3] * g.cell + 0.3
        const wu = u1 - u0, wv = v1 - v0, mid = toWorld(M, [(u0 + u1) / 2, (v0 + v1) / 2], 0, r.level)
        const cam = new THREE.OrthographicCamera(-wu / 2, wu / 2, wv / 2, -wv / 2, 0.1, 50)
        cam.position.set(mid[0], fl + 6, mid[2])
        cam.up.set(sn, 0, -c) // the model's −v is up in the picture, its u to the right
        cam.lookAt(mid[0], fl, mid[2])
        cam.updateMatrixWorld(); cam.updateProjectionMatrix()
        const k = 640 / Math.max(wu, wv), pw = Math.max(64, Math.round(wu * k)), ph = Math.max(64, Math.round(wv * k))
        rooms.push({ id: r.id, image: snapshot(cam, pw, ph), w: Math.round(wu * 10) / 10, d: Math.round(wv * 10) / 10 })
        frames[r.id] = { u0, u1, v0, v1 }
        cams[r.id] = cam
      })
      // Each storey whole, from above, every room outlined and labelled with its id: how the rooms fit together (a room
      // with two cars in it beside the driveway is the garage) is plain from this, not from one room on its own.
      ;(M.grids || []).forEach((g, L) => {
        if (!g?.w || !M.rooms.some(r => (r.level ?? 0) === L)) return
        cutAt(L)
        const fl = floorOf(M, L), wu = g.w * g.cell, wv = g.h * g.cell, mid = toWorld(M, [g.x0 + wu / 2, g.z0 + wv / 2], 0, L)
        const cam = new THREE.OrthographicCamera(-wu / 2, wu / 2, wv / 2, -wv / 2, 0.1, 50)
        cam.position.set(mid[0], fl + 6, mid[2]); cam.up.set(sn, 0, -c); cam.lookAt(mid[0], fl, mid[2]); cam.updateMatrixWorld(); cam.updateProjectionMatrix()
        const k = 1200 / Math.max(wu, wv), pw = Math.round(wu * k), ph = Math.round(wv * k), lab = MOD.unrle(g.rle, g.w * g.h), px = g.cell * k
        plans.push({ level: L, name: M.levels?.[L]?.name || '', image: snapshot(cam, pw, ph, ctx => {
          ctx.strokeStyle = '#ffe14d'; ctx.lineWidth = 3
          for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
            const l = lab[y * g.w + x]
            if (x + 1 < g.w && lab[y * g.w + x + 1] !== l) { ctx.beginPath(); ctx.moveTo((x + 1) * px, y * px); ctx.lineTo((x + 1) * px, (y + 1) * px); ctx.stroke() }
            if (y + 1 < g.h && lab[(y + 1) * g.w + x] !== l) { ctx.beginPath(); ctx.moveTo(x * px, (y + 1) * px); ctx.lineTo((x + 1) * px, (y + 1) * px); ctx.stroke() }
          }
          ctx.font = 'bold 30px sans-serif'; ctx.lineWidth = 6; ctx.strokeStyle = '#000'; ctx.fillStyle = '#fff'
          for (const r of M.rooms.filter(r => (r.level ?? 0) === L)) { const x = (r.at[0] - g.x0) * k - 20, y = (r.at[1] - g.z0) * k + 10; ctx.strokeText(r.id, x, y); ctx.fillText(r.id, x, y) }
        }) })
      })
      for (const o of M.objects) {
        cutAt(o.level)
        const at = toWorld(M, o.at, o.size[2] / 2, o.level), size = Math.max(o.size[0], o.size[1], o.size[2])
        const cam = new THREE.PerspectiveCamera(45, 1, 0.05, 60)
        cam.position.set(...at).add(new THREE.Vector3(0.55, 1.0, 0.75).setLength(size * 1.3 + 1.2))
        cam.lookAt(...at); cam.updateMatrixWorld(); cam.updateProjectionMatrix()
        objects.push({ id: o.id, image: snapshot(cam, 384, 384), size: o.size })
      }
    } finally {
      for (const [m, pl] of keepPlanes) { m.clippingPlanes = pl; m.needsUpdate = true }
      void plans
      if (view.drawn) view.drawn.visible = wasDrawn
      view.model.visible = wasModel
    }
    S.note = `Asking the Assistant what is in ${rooms.length} rooms and ${objects.length} pieces of furniture… this takes a minute or two.`; paint()
    const r = await api('/api/house/identify', { method: 'POST', body: JSON.stringify({ plans, rooms, objects }) })
    S.note = ''
    if (r.status !== 200 || !r.body) { S.making = false; S.msg = r.body?.error || 'The pictures couldn’t be looked at.'; return paint() }
    // What came back, as changes to the model.
    const ch = { rooms: [], objects: [], splits: [] }
    for (const a of r.body.rooms || []) {
      const room = M.rooms.find(x => x.id === a.id)
      if (!room) continue
      // A name somebody gave stays; one the AI gave before is its guess, and this look replaces it.
      ch.rooms.push({ id: room.id, ...(room.name && !room.auto ? {} : { name: a.name || '', auto: true }), floor: a.floor })
      // One open space that is two rooms: split it where the picture says (its left/top part keeps this room).
      const sp = a.split, f = frames[a.id]
      if (sp && sp.line !== 'none' && f && sp.at > 0.1 && sp.at < 0.9 && !(room.name && !room.auto)) ch.splits.push({ room: room.id, axis: sp.line === 'down' ? 'u' : 'v', at: sp.line === 'down' ? f.u0 + sp.at * (f.u1 - f.u0) : f.v0 + sp.at * (f.v1 - f.v0), first: sp.first, second: sp.second, auto: true })
    }
    const kept = []
    for (const a of r.body.objects || []) {
      const o = M.objects.find(x => x.id === a.id)
      if (!o) continue
      if ((a.kind === 'none' || a.kind === 'box' || MOD.tooSmall(a.kind, o.size)) && !S.plan.pins.some(p => p.obj === o.id)) ch.objects.push({ id: o.id, remove: true })
      else if (a.kind !== 'none') { const size = MOD.fitKind(a.kind, o.size), turn = MOD.faceOf(M, { ...o, kind: a.kind, size }); ch.objects.push({ id: o.id, kind: a.kind, size, turn, ...(o.label ? {} : { label: a.label }) }); kept.push({ ...o, kind: a.kind, size }) }
    }
    for (const o of M.objects) if (!(r.body.objects || []).some(a => a.id === o.id)) kept.push(o)
    // Things seen in the room pictures that the shapes missed: added where nothing is yet.
    for (const a of r.body.rooms || []) {
      const cam = cams[a.id], level = M.rooms.find(x => x.id === a.id)?.level ?? 0
      if (!cam) continue
      for (const t of a.things || []) {
        if (!(t.w > 0) || !(t.h > 0) || t.kind === 'box') continue
        const p = (x, y) => toModel(M, new THREE.Vector3(x * 2 - 1, -(y * 2 - 1), 0).unproject(cam))
        const a0 = p(t.x - t.w / 2, t.y - t.h / 2), a1 = p(t.x + t.w / 2, t.y + t.h / 2), at = [(a0[0] + a1[0]) / 2, (a0[1] + a1[1]) / 2]
        const size = [Math.abs(a1[0] - a0[0]), Math.abs(a1[1] - a0[1])]
        if (kept.some(o => (o.level ?? 0) === level && Math.abs(o.at[0] - at[0]) < Math.max(0.5, o.size[0] / 2) && Math.abs(o.at[1] - at[1]) < Math.max(0.5, o.size[1] / 2))) continue
        if (size[0] < 0.15 || size[1] < 0.05 || size[0] > 6 || size[1] > 6) continue
        const o = { kind: t.kind, label: t.label, level, at: at.map(n => Math.round(n * 100) / 100), size: MOD.fitKind(t.kind, [...size.map(n => Math.round(Math.max(0.1, n) * 100) / 100), KIND_HEIGHT[t.kind] || 0.8]) }
        o.turn = MOD.faceOf(M, o)
        ch.objects.push(o); kept.push(o)
      }
    }
    await changeModel(ch)
    S.making = false
    S.msg = ''
    S.note = `Done: ${ch.rooms.length} rooms named, ${ch.objects.filter(o => o.id && !o.remove).length} pieces checked, ${ch.objects.filter(o => o.remove).length} removed, ${ch.objects.filter(o => !o.id).length} added. Edit anything that’s wrong.`
    paint()
    setTimeout(() => { S.note = ''; paint() }, 15000)
  }

  // The model in the world: the model's frame turned by its angle.
  const toWorld = (M, at, y = 0, level) => { const c = Math.cos(M.angle), s = Math.sin(M.angle); return [at[0] * c - at[1] * s, floorOf(M, level) + y, at[0] * s + at[1] * c] }
  const toModel = (M, p) => { const c = Math.cos(M.angle), s = Math.sin(M.angle); return [p.x * c + p.z * s, -p.x * s + p.z * c] }
  async function changeModel(body) {
    const r = await api('/api/house/model', { method: 'POST', body: JSON.stringify(body) })
    if (r.body?.model) { S.msg = ''; await refreshModel(true); await pollLive() } else S.msg = r.body?.error || 'That change didn’t save.'
    paint()
  }
  const linkThing = (oid, link) => { const o = S.plan.model?.objects.find(x => x.id === oid); return changeModel({ objects: [{ id: oid, link, ...(link && !o?.label ? { label: link.kind === 'tv' ? 'TV' : link.kind === 'pc' ? 'This computer' : link.kind === 'device' ? ((d => d && devName(d))((S.every || []).find(d => d.key === link.target)) || THING[o?.kind]) : link.kind === 'smart' ? (S.smart || []).find(t => t.id === link.target)?.name || THING[o?.kind] : THING[o?.kind] } : {}) }] }) }

  function screenOf(pos) {
    const { THREE, camera, el } = view
    const v = new THREE.Vector3(...pos).project(camera)
    return v.z > 1 ? null : [(v.x + 1) / 2 * el.clientWidth, (1 - v.y) / 2 * el.clientHeight]
  }
  function placePins() {
    if (!view) return
    const box = view.el.querySelector('.hs-pins')
    if (!box) return
    const M = S.plan.model
    for (const n of box.children) {
      let pos = null
      if (n.dataset.label && M) { const r = M.rooms.find(x => x.id === n.dataset.label); if (r) pos = toWorld(M, r.at, 0.02, r.level) }
      else { const p = n.dataset.room ? S.plan.rooms.find(r => r.id === n.dataset.room) : S.plan.pins.find(x => x.id === n.dataset.pin); pos = p?.pos }
      const at = pos && screenOf(pos)
      n.style.display = at ? '' : 'none'
      if (at) n.style.transform = `translate(${at[0]}px, ${at[1]}px) translate(-50%, ${n.dataset.label ? '-50%' : '-100%'})`
    }
  }
  function rayHits(e, obj) {
    const { THREE, camera, renderer } = view, r = renderer.domElement.getBoundingClientRect(), ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera)
    return ray.intersectObject(obj, true)
  }
  function onStageClick(e) {
    if (!view?.model) return
    const target = modelLook() ? view.drawn : view.model
    if (S.erasing && !modelLook()) {
      const hit = rayHits(e, view.model).find(visibleHit)
      if (!hit) return
      S.plan.erase = [...(S.plan.erase || []), { pos: [hit.point.x, hit.point.y, hit.point.z].map(v => Math.round(v * 1000) / 1000), r: S.brush }]
      cleanup()
      return savePlan()
    }
    if (S.placing?.kind === 'thing' && modelLook()) {
      const hit = rayHits(e, view.drawn)[0]
      if (!hit) return
      const M = S.plan.model, at = toModel(M, hit.point).map(n => Math.round(n * 100) / 100), level = nearestLevel(M, hit.point.y)
      S.placing = null
      return api('/api/house/model', { method: 'POST', body: JSON.stringify({ objects: [{ kind: 'tv', at, level, size: [1.2, 0.4, 1.1], turn: MOD.faceOf(M, { kind: 'tv', at, level, size: [1.2, 0.4, 1.1] }) }] }) }).then(async r => { if (r.body?.changed?.[0]) S.pick = { object: r.body.changed[0] }; await refreshModel(true); paint() })
    }
    if (S.placing) {
      // A room's name sits on its floor: the first surface facing up, not a wall in front of it.
      const hits = rayHits(e, target).filter(visibleHit)
      const hit = (S.placing.kind === 'room' && hits.find(h => h.face && h.face.normal.clone().transformDirection(h.object.matrixWorld).y > 0.6)) || hits[0]
      if (!hit) return
      S.placing = { ...S.placing, pos: [hit.point.x, hit.point.y + .15, hit.point.z].map(v => Math.round(v * 1000) / 1000) }
      return paint()
    }
    // In the model, Edit picks a thing or a room to change.
    if (S.edit && modelLook()) {
      const hit = rayHits(e, view.drawn)[0]
      let o = hit?.object
      while (o && !o.userData.object && !o.userData.room && !o.userData.wall) o = o.parent
      S.pick = o ? (o.userData.object ? { object: o.userData.object } : o.userData.room ? { room: o.userData.room } : { wall: o.userData.wall }) : null
      paint()
    }
  }
  function flyTo(pos) {
    if (!view) return
    const { THREE, camera, controls } = view, to = new THREE.Vector3(...pos)
    const off = camera.position.clone().sub(controls.target).setLength(Math.max(3.5, Math.min(7, camera.position.distanceTo(controls.target) * .6)))
    view.fly = { t: performance.now(), from: camera.position.clone(), to: to.clone().add(off), tFrom: controls.target.clone(), tTo: to }
  }

  // ---------- lining scans up ----------
  async function moveScan(sid, change) {
    const s = S.scans.find(x => x.id === sid)
    if (!s) return
    Object.assign(s, change)
    const g = view?.model?.children.find(c => c.userData.scan === sid)
    if (g) { place(g, s); view.model.visible = true; if (modelLook()) { S.look = 'scan'; drawModel() } }
    paint()
    clearTimeout(moveScan.t)
    moveScan.t = setTimeout(async () => {
      const r = await api(`/api/house/scan/${sid}`, { method: 'POST', body: JSON.stringify({ x: s.x, y: s.y, z: s.z, spin: s.spin }) })
      if (r.body?.scans) S.scans = r.body.scans
      // Moving a scan moves its triangles: what was loose or erased is worked out again.
      view.loose = null; cleanup()
    }, 400)
  }
  // All the scans joined into one house by their walls (house-model.js lineUp), then saved, then the model made again.
  async function lineUpAll() {
    if (!view?.model || S.scans.length < 2) return
    S.making = true; S.msg = ''; S.look = 'scan'; drawModel(); paint()
    await new Promise(r => setTimeout(r, 30))
    try {
      const groups = view.model.children.filter(g => g.userData.scan)
      for (const g of groups) { g.position.set(0, 0, 0); g.rotation.y = 0 }
      view.model.updateMatrixWorld(true)
      const prints = groups.map(g => { const meshes = []; g.traverse(o => { if (o.isMesh && o.geometry?.index) meshes.push(o) }); return { id: g.userData.scan, meshes } })
      const places = MOD.lineUp(view.THREE, prints)
      for (const pl of places) {
        const s = S.scans.find(x => x.id === pl.id)
        Object.assign(s, { x: pl.x, y: pl.y, z: pl.z, spin: pl.spin })
        await api(`/api/house/scan/${pl.id}`, { method: 'POST', body: JSON.stringify({ x: pl.x, y: pl.y, z: pl.z, spin: pl.spin }) })
      }
      for (const g of groups) { const s = S.scans.find(x => x.id === g.userData.scan); if (s) place(g, s) }
      view.loose = null; cleanup(); cut(); fit()
    } catch (e) { S.msg = `The scans couldn’t be lined up: ${e.message}` }
    S.making = false
    paint()
  }
  // Turn a scan so its walls run the same way as the first scan's (to the nearest of the four ways), then the user only
  // has to slide it into place.
  function squareUp(sid) {
    const groups = view?.model?.children || [], first = groups[0], g = groups.find(c => c.userData.scan === sid)
    if (!g || !first || g === first) return
    const meshes = o => { const m = []; o.traverse(c => { if (c.isMesh && c.geometry?.index) m.push(c) }); return m }
    const a0 = MOD.wallAngle(view.THREE, meshes(first)), a1 = MOD.wallAngle(view.THREE, meshes(g))
    const s = S.scans.find(x => x.id === sid)
    // A turn about y by d changes the walls' angle by −d.
    let d = (a1 - a0) * 180 / Math.PI
    d = ((d % 90) + 135) % 90 - 45
    moveScan(sid, { spin: Math.round(((s.spin || 0) + d + 360) % 360 * 10) / 10 })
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
  function pickHTML() {
    const M = S.plan.model, k = S.pick
    if (!k || !M || !S.edit) return ''
    if (k.object) {
      const o = M.objects.find(x => x.id === k.object)
      if (!o) return ''
      return `<div class="hs-card"><h3>${E(o.label || THING[o.kind])} <em>${o.size.map(n => n.toFixed(1)).join(' × ')} m</em></h3><div class="hs-form">
        <label>What it is<select data-hsokind="${o.id}">${Object.entries(THING).map(([v, t]) => `<option value="${v}"${o.kind === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <label>Name (optional)<input data-hsolabel="${o.id}" maxlength="40" value="${E(o.label || '')}" placeholder="${E(THING[o.kind])}"></label>
        ${linkHTML(o)}
        <div class="hs-nudge">Move <button type="button" class="hs-x sq" data-hsomove="${o.id}:0:-0.1">←</button><button type="button" class="hs-x sq" data-hsomove="${o.id}:0:0.1">→</button><button type="button" class="hs-x sq" data-hsomove="${o.id}:1:-0.1">↑</button><button type="button" class="hs-x sq" data-hsomove="${o.id}:1:0.1">↓</button>
          Size <button type="button" class="hs-x sq" data-hsosize="${o.id}:0.9">−</button><button type="button" class="hs-x sq" data-hsosize="${o.id}:1.1">+</button></div>
        <div class="btns"><button type="button" class="hs-x" data-hsoturn="${o.id}">Turn</button><button type="button" class="hs-x" data-hsodel="${o.id}">Remove</button><button type="button" class="hs-x" data-hsunpick>Done</button></div></div></div>`
    }
    if (k.room) {
      const r = M.rooms.find(x => x.id === k.room)
      if (!r) return ''
      return `<div class="hs-card"><h3>Room <em>${r.area} m²</em></h3><div class="hs-form">
        <label>Name<input data-hsrname="${r.id}" maxlength="40" value="${E(r.name)}" placeholder="${E(MOD.guessName(M, r) || 'Living room')}"></label>
        <label>Floor<select data-hsrfloor="${r.id}">${Object.entries(FLOOR).map(([v, t]) => `<option value="${v}"${r.floor === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <div class="btns"><button type="button" class="hs-x" data-hsunpick>Done</button></div></div></div>`
    }
    if (k.wall) return `<div class="hs-card"><h3>Wall</h3><p class="hs-empty">Not a wall? Remove it; the rooms stay as they are until the model is made again.</p><div class="hs-form"><div class="btns" style="margin-top:10px"><button type="button" class="hs-x" data-hswdel="${k.wall}">Remove</button><button type="button" class="hs-x" data-hsunpick>Done</button></div></div></div>`
    return ''
  }
  // What a thing in the model is linked to: the TV running LocalHub, this computer, a device on the network, or a Home
  // Assistant entity. A linked thing gets a pin on top of it, with what it is doing now and its controls.
  function linkHTML(o) {
    const pin = S.plan.pins.find(p => p.obj === o.id), cur = pin ? `${pin.kind}|${pin.target}` : ''
    const opts = [['', 'Nothing'], ['tv|', 'The TV running LocalHub'], ['pc|', 'This computer']]
    for (const d of S.every || []) if (d.key !== 'self') opts.push([`device|${d.key}`, `${devName(d)} · ${d.online ? 'online' : 'offline'}`])
    if (pin?.kind === 'device' && !opts.some(x => x[0] === cur)) opts.push([cur, `${pin.label || pin.target} (not in Devices now)`])
    for (const t of S.smart || []) opts.push([`smart|${t.id}`, `${t.name} · ${t.text}`])
    if (pin?.kind === 'smart' && !opts.some(x => x[0] === cur)) opts.push([cur, `${pin.label || pin.target} (not found now)`])
    opts.push(['ha|', 'A Home Assistant light, switch or thermostat…'])
    const ha = pin?.kind === 'ha' || S.haFor === o.id
    return `<label>Linked to<select data-hsolink="${o.id}">${opts.map(([v, t]) => `<option value="${E(v)}"${(ha ? v === 'ha|' : v === cur) ? ' selected' : ''}>${E(t)}</option>`).join('')}</select></label>
      ${ha ? `<label>Home Assistant entity<input data-hsoha="${o.id}" maxlength="120" value="${E(pin?.kind === 'ha' ? pin.target : '')}" placeholder="media_player.bedroom_tv"></label>` : ''}
      ${pin ? `<div class="hs-row" style="padding:4px 0 0"><i class="d${S.live[pin.id]?.on ? ' on' : ''}"></i><div class="t"><span>${E(S.live[pin.id]?.text || KIND[pin.kind])}</span></div>${controlsFor(pin)}</div>` : ''}`
  }
  const WALLS = ['#f6f4f0', '#e9e4da', '#d9dde2', '#c9d3c4', '#e7d3c3', '#b9c4cf', '#3b3d42']
  function lookHTML() {
    const M = S.plan.model
    if (!S.edit || !modelLook()) return ''
    const st = M.style || {}
    return `<div class="hs-card"><h3>Look</h3><div class="hs-form">
      <label>Walls<span class="hs-swatches">${WALLS.map(c => `<button type="button" class="hs-sw${st.walls === c ? ' on' : ''}" style="background:${c}" data-hsstyle="walls:${c}" aria-label="Walls ${c}"></button>`).join('')}<input type="color" value="${st.walls || '#f6f4f0'}" data-hscolor="walls" aria-label="Any wall colour"></span></label>
      <label>Wall tops<span class="hs-swatches">${['#6f6a65', '#3a3a3c', '#9a8f84', '#ffffff'].map(c => `<button type="button" class="hs-sw${st.caps === c ? ' on' : ''}" style="background:${c}" data-hsstyle="caps:${c}" aria-label="Wall tops ${c}"></button>`).join('')}<input type="color" value="${st.caps || '#6f6a65'}" data-hscolor="caps" aria-label="Any wall-top colour"></span></label>
      <label>Background<select data-hstheme>${[['auto', 'Like LocalHub'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => `<option value="${v}"${(st.theme || 'auto') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div></div>`
  }
  function scansHTML() {
    if (!S.edit || !S.scans.length) return ''
    const st = S.step
    return `<div class="hs-card"><h3>Scans <em>${S.scans.length}</em></h3>${S.scans.length > 1 ? '<p class="hs-empty" style="margin-bottom:8px">Each part of the home is its own scan. Line them up here (Square up turns one to match the first), then Make model.</p>' : ''}
      ${S.scans.map((s, i) => `<div class="hs-row" style="flex-wrap:wrap"><div class="t"><strong>${E(s.name)}</strong><span>${Math.round(s.size / 2 ** 20)} MB${i ? ` · ${(s.x || 0).toFixed(2)}, ${(s.z || 0).toFixed(2)} m · ${(s.spin || 0).toFixed(1)}°${s.y ? ` · ${s.y > 0 ? '+' : ''}${s.y.toFixed(2)} m up` : ''}` : ' · stays put'}</span></div><button type="button" class="hs-x" data-hsscandel="${s.id}">Remove</button>
        ${i ? `<div class="hs-nudge" style="width:100%">
          <button type="button" class="hs-x sq" data-hsmove="${s.id}:x:-${st}" title="Left">←</button><button type="button" class="hs-x sq" data-hsmove="${s.id}:x:${st}" title="Right">→</button>
          <button type="button" class="hs-x sq" data-hsmove="${s.id}:z:-${st}" title="Back">↑</button><button type="button" class="hs-x sq" data-hsmove="${s.id}:z:${st}" title="Forward">↓</button>
          <button type="button" class="hs-x sq" data-hsmove="${s.id}:spin:-${st >= 0.5 ? 90 : 2}" title="Turn left">⟲</button><button type="button" class="hs-x sq" data-hsmove="${s.id}:spin:${st >= 0.5 ? 90 : 2}" title="Turn right">⟳</button>
          <button type="button" class="hs-x" data-hsmove="${s.id}:y:${st}" title="Up a bit, for another floor">Up</button><button type="button" class="hs-x" data-hsmove="${s.id}:y:-${st}">Down</button>
          <button type="button" class="hs-x" data-hssquare="${s.id}">Square up</button></div>` : ''}</div>`).join('')}
      ${S.scans.length > 1 ? `<div class="hs-nudge"><button type="button" class="hs-x go" data-hslineup${S.making ? ' disabled' : ''}>Line up automatically</button></div>` : ''}
      ${S.scans.length > 1 ? `<div class="hs-nudge">Step <select class="hs-sel" data-hsstep>${[[0.02, '2 cm · 2°'], [0.1, '10 cm · 2°'], [0.5, '50 cm · 90°'], [1, '1 m · 90°']].map(([v, t]) => `<option value="${v}"${S.step === v ? ' selected' : ''}>${t}</option>`).join('')}</select></div>` : ''}</div>`
  }
  function sideHTML() {
    const P = S.plan, pl = S.placing, M = P.model
    const placing = pl && pl.kind !== 'thing' ? `<div class="hs-card"><h3>${pl.kind === 'room' ? 'Name a room' : 'Add a pin'}</h3>${pl.pos ? `<form class="hs-form" data-hsform>
      <label>${pl.kind === 'room' ? 'Room' : 'Label'}<input name="name" required maxlength="40" value="${E(pl.name || '')}" placeholder="${pl.kind === 'room' ? 'Living room' : 'Living room TV'}"></label>
      ${pl.kind === 'room' ? '' : `<label>What is it<select name="kind">${Object.entries(KIND).map(([k, t]) => `<option value="${k}"${pl.pinKind === k ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Home Assistant entity (for a light, switch or thermostat)<input name="target" maxlength="120" value="${E(pl.target || '')}" placeholder="climate.hallway"></label>
      <label>In room<select name="room"><option value="">None</option>${roomsList().map(r => `<option value="${E(r.id)}">${E(r.name)}</option>`).join('')}</select></label>`}
      <div class="btns"><button type="button" class="hs-x" data-hscancel>Cancel</button><button class="hs-x go">Save</button></div></form>` : `<p class="hs-empty">Click the spot in the house where it is.</p><div class="btns" style="margin-top:10px;text-align:right"><button type="button" class="hs-x" data-hscancel>Cancel</button></div>`}</div>` : ''
    const making = S.note ? `<div class="hs-note">${E(S.note)}</div>` : S.making ? '<div class="hs-note">Working on the scans… this can take a few seconds.</div>' : ''
    const rooms = M && modelLook()
      ? `<div class="hs-card"><h3>Rooms <em>${M.rooms.filter(onShown).length || ''}</em></h3>${M.rooms.length ? `<div class="hs-chips">${M.rooms.filter(onShown).map(r => `<button type="button" class="hs-chip" data-hsfly="${E(r.id)}"${r.name ? '' : ' style="opacity:.7;font-style:italic"'}>${E(roomName(r) || 'Unnamed')}</button>`).join('')}</div>${S.edit ? '<p class="hs-empty" style="margin-top:10px">Click a room’s floor or a piece of furniture to name it or change it, or ask the Assistant (“the room with the bed is Jake’s room”).</p>' : M.rooms.some(r => !r.name) ? '<p class="hs-empty" style="margin-top:10px">Grey names are guesses: Edit and click a room to name it, or ask the Assistant.</p>' : ''}` : '<p class="hs-empty">No rooms found. Line the scans up, then Make model again.</p>'}</div>`
      : `<div class="hs-card"><h3>Rooms <em>${P.rooms.length || ''}</em></h3>${P.rooms.length ? `<div class="hs-chips">${P.rooms.map(r => `<button type="button" class="hs-chip" data-hsfly="${E(r.id)}">${E(r.name)}</button>`).join('')}</div>` : `<p class="hs-empty">${S.scans.length ? 'Choose Make model to find the rooms in your scans, or Edit, then Name a room, and click inside it.' : 'None yet. Choose Edit, then Name a room, and click inside it.'}</p>`}</div>`
    const things = `<div class="hs-card"><h3>In the house <em>${P.pins.length || ''}</em></h3>${P.pins.length ? P.pins.map(x => { const l = S.live[x.id] || {}, room = roomsList().find(r => r.id === x.room); return `<div class="hs-row"><i class="d${l.on ? ' on' : ''}"></i><div class="t" data-hspick="${x.id}"><strong>${E(x.label || KIND[x.kind])}</strong><span>${E([room?.name, l.text || KIND[x.kind]].filter(Boolean).join(' · '))}</span></div>${controlsFor(x)}${S.edit ? `<button type="button" class="hs-x" data-hsdel="${x.id}">Remove</button>` : ''}</div>` }).join('') : '<p class="hs-empty">Pin the TV, this computer, a thermostat or anything on your network where it is in the house, and control it from here or ask the Assistant.</p>'}</div>`
    const every = S.every || []
    const devs = `<div class="hs-card"><h3>Devices <em>${every.length || ''}</em></h3>${every.length ? every.map(d => { const v = d.via?.find(v => v.online) || d.via?.[0]; return `<div class="hs-row"><i class="d${d.online ? ' on' : ''}"></i><div class="t"><strong>${E(devName(d))}</strong><span>${E([v?.network, v?.address].filter(Boolean).join(' · '))}</span></div>${d.key !== 'self' && !S.plan.pins.some(x => x.kind === 'device' && x.target === d.key) ? `<button type="button" class="hs-x" data-hspindev="${E(d.key)}">Pin</button>` : ''}</div>` }).join('') + '<p class="hs-empty" style="margin-top:8px">Name devices in the Devices tab.</p>' : '<p class="hs-empty">Looking…</p>'}</div>`
    return (S.msg ? `<div class="hs-msg">${E(S.msg)}</div>` : '') + making + placing + pickHTML() + scansHTML() + rooms + things + devs
  }
  // The rooms a pin can be in: the model's when there is one (named or guessed), else the hand-named ones.
  const roomsList = () => (S.plan.model ? S.plan.model.rooms.map(r => ({ id: r.id, name: roomName(r) || `Room ${r.id.slice(1)}` })) : S.plan.rooms)
  // The storey a height in the world is on: the highest floor at or below it (with a little give).
  const nearestLevel = (M, y) => { let best = 0; (M.levels || []).forEach((l, i) => { if (y >= l.floor - 0.3) best = i }); return best }
  function pinsHTML() {
    const M = S.plan.model
    const labels = modelLook()
      ? M.rooms.filter(r => roomName(r) && onShown(r)).map(r => `<div class="hs-pin label${r.name ? '' : ' guess'}${S.pick?.room === r.id ? ' picked' : ''}" data-label="${E(r.id)}"><b>${E(roomName(r))}</b></div>`).join('')
      : S.plan.rooms.map(r => `<div class="hs-pin room" data-room="${E(r.id)}"><b>${E(r.name)}</b></div>`).join('')
    const lv = modelLook() ? shownLevel() : 'all', M2 = S.plan.model
    const pinShown = x => lv === 'all' || !M2?.levels || M2.levels.length < 2 || nearestLevel(M2, x.pos[1]) === lv
    return labels + S.plan.pins.filter(pinShown).map(x => { const l = S.live[x.id] || {}; return `<div class="hs-pin${l.on ? ' on' : ''}${S.sel === x.id ? ' sel' : ''}" data-pin="${E(x.id)}"><b><i></i>${E(x.label || KIND[x.kind])}</b></div>` }).join('')
  }
  function paint() {
    const root = document.querySelector('.hs')
    if (!root) return
    const stage = root.querySelector('.hs-stage')
    root.querySelector('.hs-side').innerHTML = sideHTML()
    root.querySelector('.hs-pins').innerHTML = pinsHTML()
    root.querySelector('.hs-bar').innerHTML = barHTML()
    stage.classList.toggle('paper', modelLook() && !night()); stage.classList.toggle('dusk', modelLook() && night())
    root.querySelector('.hs-hint')?.remove()
    if (S.placing && !S.placing.pos) stage.insertAdjacentHTML('beforeend', `<div class="hs-hint">${S.placing.kind === 'thing' ? 'Click the floor where it goes' : 'Click where it is in the house'}</div>`)
    else if (S.erasing) stage.insertAdjacentHTML('beforeend', '<div class="hs-hint">Click on a person, or anything else, to hide it</div>')
    else if (S.edit && modelLook() && !S.pick) stage.insertAdjacentHTML('beforeend', '<div class="hs-hint">Click a room or a piece of furniture to change it</div>')
    stage.classList.toggle('placing', !!S.erasing || (!!S.placing && !S.placing.pos))
    placePins()
  }
  const barHTML = () => {
    const real = S.scans.length > 0, M = S.plan.model
    return `<button type="button" class="hs-b" data-hsupload>${real ? 'Add a scan' : 'Add your scan'}</button>`
      + (M && real ? `<div class="hs-seg"><button type="button" data-hslook="model"${modelLook() ? ' class="on"' : ''}>Model</button><button type="button" data-hslook="scan"${modelLook() ? '' : ' class="on"'}>Scan</button></div>` : '')
      + (modelLook() && (M.levels?.length || 1) > 1 ? `<div class="hs-seg">${M.levels.map((l, i) => `<button type="button" data-hslevel="${i}"${shownLevel() === i ? ' class="on"' : ''}>${E(l.name || `Floor ${i + 1}`)}</button>`).join('')}<button type="button" data-hslevel="all"${shownLevel() === 'all' ? ' class="on"' : ''}>All</button></div>` : '')
      + `<button type="button" class="hs-b" data-hsabove title="Look straight down at the plan; click again to look from the side">From above</button>`
      + `<button type="button" class="hs-b${S.edit ? ' on' : ''}" data-hsedit>${S.edit ? 'Done' : 'Edit'}</button>`
      + (real && (S.edit || !M) ? `<button type="button" class="hs-b" data-hsmake${S.making ? ' disabled' : ''} title="Read walls, rooms and furniture from the scans">${M ? 'Make model again' : 'Make model'}</button>` : '')
      + (real && !modelLook() ? `<button type="button" class="hs-b${S.roof ? ' on' : ''}" data-hsroof title="Show the ceiling, or look down into the rooms">Roof ${S.roof ? 'on' : 'off'}</button>` : '')
      + (S.edit ? `<button type="button" class="hs-b" data-hsplace="pin">Add a pin</button>` : '')
      + (S.edit && modelLook() ? `<button type="button" class="hs-b" data-hsplace="thing" title="Add something the scan missed, like a TV">Add a thing</button>` : '')
      + (M && real && (S.edit || M.rooms.every(r => !r.name)) ? `<button type="button" class="hs-b" data-hsidentify${S.making ? ' disabled' : ''} title="The Assistant looks at pictures of the scans and names the rooms and furniture">Identify with AI</button>` : '')
      + (S.edit && !modelLook() ? `<button type="button" class="hs-b" data-hsplace="room">Name a room</button><button type="button" class="hs-b${S.erasing ? ' on' : ''}" data-hserase>Eraser</button>` : '')
      + (S.edit && S.erasing && !modelLook() ? `<label class="hs-b" style="display:flex;align-items:center;gap:8px">Size<input type="range" min="0.1" max="1.5" step="0.05" value="${S.brush}" data-hsbrush style="width:90px"></label><button type="button" class="hs-b" data-hsundo${(S.plan.erase || []).length ? '' : ' disabled'}>Undo</button><button type="button" class="hs-b" data-hsreset${(S.plan.erase || []).length ? '' : ' disabled'}>Show all</button>` : '')
      + (S.edit && real && !modelLook() ? '<button type="button" class="hs-b" data-hsturn title="Turn the scans a quarter turn if they lie on their side">Turn</button>' : '')
      + (S.edit && real && !modelLook() ? `<button type="button" class="hs-b${S.plan.tidy !== false ? ' on' : ''}" data-hstidy title="Hide loose bits that float apart from the house, like someone walking past">Tidy ${S.plan.tidy !== false ? 'on' : 'off'}</button>` : '')
      + `<span class="hs-tag">${modelLook() ? `${M.rooms.length} rooms · ${M.objects.length} things · from ${S.scans.length} scan${S.scans.length === 1 ? '' : 's'}` : real ? `${S.scans.length === 1 ? E(S.scans[0].name) : `${S.scans.length} scans`} · ${Math.round(S.scans.reduce((a, s) => a + s.size, 0) / 2 ** 20)} MB${S.hidden ? ` · ${S.hidden.toLocaleString()} bits hidden` : ''}` : 'Sample house: add your own scan (.usdz, .fbx or .glb)'}</span>`
      + '<input type="file" accept=".glb,.usdz,.fbx,model/gltf-binary,model/vnd.usdz+zip" multiple hidden data-hsfile>'
  }

  async function upload(files) {
    files = [...(files || [])].filter(Boolean)
    if (!files.length) return
    S.msg = ''; S.busy = 'upload'
    for (const file of files) {
      const tag = document.querySelector('.hs-tag'); if (tag) tag.textContent = `Adding ${file.name}…`
      const r = await fetch('/api/house/scan', { method: 'PUT', headers: { 'x-hub': '1', 'x-name': encodeURIComponent(file.name) }, body: file })
      let b = null; try { b = await r.json() } catch {}
      if (!r.ok) { S.msg = b?.error || `${file.name} couldn’t be added.`; break }
      S.scans = b.scans || S.scans
    }
    S.busy = ''
    // A second scan starts in edit, ready to be lined up.
    if (S.scans.length > 1) { S.edit = true; S.look = 'scan' }
    if (view) await showModel()
    if (S.scans.length === 1 && !S.plan.model) await makeModel()
    paint()
  }

  document.addEventListener('click', e => {
    const part = e.target.closest?.('[data-hspart]')
    if (part) {
      S.part = part.dataset.hspart
      return showPart()
    }
    const root = e.target.closest?.('.hs')
    if (!root) return
    const t = e.target.closest('[data-hslevel],[data-hsidentify],[data-hsabove],[data-hslineup],[data-hslook],[data-hsmake],[data-hsmove],[data-hssquare],[data-hsscandel],[data-hsoturn],[data-hsodel],[data-hswdel],[data-hsunpick],[data-hsroof],[data-hsturn],[data-hserase],[data-hsundo],[data-hsreset],[data-hstidy],[data-hsupload],[data-hsedit],[data-hsplace],[data-hscancel],[data-hsfly],[data-hspick],[data-hsact],[data-hsdel],[data-hspindev],.hs-pin')
    if (!t) return
    if (t.matches('[data-hslook]')) { S.look = t.dataset.hslook; S.pick = null; S.erasing = false; drawModel(); fit(); return paint() }
    if (t.matches('[data-hsmake]')) return makeModel()
    if (t.matches('[data-hsmove]')) { const [sid, k, d] = t.dataset.hsmove.split(':'), s = S.scans.find(x => x.id === sid); if (s) moveScan(sid, { [k]: Math.round(((s[k] || 0) + Number(d)) * 1000) / 1000 }); return }
    if (t.matches('[data-hslineup]')) return lineUpAll()
    if (t.matches('[data-hslevel]')) { S.level = t.dataset.hslevel === 'all' ? 'all' : Number(t.dataset.hslevel); S.pick = null; drawModel(); fit(); return paint() }
    if (t.matches('[data-hsidentify]')) return identifyAll()
    if (t.matches('[data-hsabove]')) { if (view) { if (view.camera.position.y - view.controls.target.y > view.camera.position.distanceTo(view.controls.target) * 0.98) fit(); else fromAbove() } return }
    if (t.matches('[data-hssquare]')) return squareUp(t.dataset.hssquare)
    if (t.matches('[data-hsscandel]')) {
      const s = S.scans.find(x => x.id === t.dataset.hsscandel)
      if (!s || !confirm(`Remove ${s.name} from the house? The model stays until it is made again.`)) return
      return api(`/api/house/scan/${s.id}`, { method: 'DELETE' }).then(r => { if (r.body?.scans) S.scans = r.body.scans; return view && showModel() }).then(paint)
    }
    if (t.matches('[data-hsomove]')) { const [oid, k, d] = t.dataset.hsomove.split(':'), o = S.plan.model.objects.find(x => x.id === oid); if (!o) return; const at = [...o.at]; at[k] = Math.round((at[k] + Number(d)) * 100) / 100; return changeModel({ objects: [{ id: oid, at }] }) }
    if (t.matches('[data-hsosize]')) { const [oid, f] = t.dataset.hsosize.split(':'), o = S.plan.model.objects.find(x => x.id === oid); if (!o) return; return changeModel({ objects: [{ id: oid, size: [o.size[0] * f, o.size[1] * f, o.size[2]].map(n => Math.round(n * 100) / 100) }] }) }
    if (t.matches('[data-hsstyle]')) { const [k, v] = t.dataset.hsstyle.split(':'); return changeModel({ style: { [k]: v } }) }
    if (t.matches('[data-hsoturn]')) { const o = S.plan.model.objects.find(x => x.id === t.dataset.hsoturn); return o && changeModel({ objects: [{ id: o.id, turn: ((o.turn || 0) + 1) % 4 }] }) }
    if (t.matches('[data-hsodel]')) { S.pick = null; return changeModel({ objects: [{ id: t.dataset.hsodel, remove: true }] }) }
    if (t.matches('[data-hswdel]')) { S.pick = null; return changeModel({ walls: [{ id: t.dataset.hswdel, remove: true }] }) }
    if (t.matches('[data-hsunpick]')) { S.pick = null; return paint() }
    if (t.matches('[data-hsroof]')) { S.roof = !S.roof; cut(); return paint() }
    if (t.matches('[data-hsturn]')) { S.plan.turn = ((S.plan.turn || 0) + 1) % 4; return savePlan().then(() => view && showModel()).then(paint) }
    if (t.matches('[data-hserase]')) { S.erasing = !S.erasing; S.placing = null; return paint() }
    if (t.matches('[data-hsundo]')) { S.plan.erase = (S.plan.erase || []).slice(0, -1); cleanup(); return savePlan() }
    if (t.matches('[data-hsreset]')) { S.plan.erase = []; cleanup(); return savePlan() }
    if (t.matches('[data-hstidy]')) { S.plan.tidy = S.plan.tidy === false; cleanup(); return savePlan() }
    if (t.matches('[data-hsupload]')) return root.querySelector('[data-hsfile]').click()
    if (t.matches('[data-hsedit]')) { S.edit = !S.edit; S.placing = null; S.erasing = false; S.pick = null; return paint() }
    if (t.matches('[data-hsplace]')) { S.placing = { kind: t.dataset.hsplace }; S.erasing = false; S.pick = null; return paint() }
    if (t.matches('[data-hscancel]')) { S.placing = null; return paint() }
    if (t.matches('[data-hsfly]')) {
      const M = S.plan.model, mr = modelLook() && M.rooms.find(x => x.id === t.dataset.hsfly), r = !mr && S.plan.rooms.find(x => x.id === t.dataset.hsfly)
      if (mr) { flyTo(toWorld(M, mr.at, 0, mr.level)); if (S.edit) { S.pick = { room: mr.id }; paint() } } else if (r) flyTo(r.pos)
      return
    }
    if (t.matches('[data-hspick]') || t.matches('.hs-pin')) {
      if (t.dataset.label) { if (S.edit) { S.pick = { room: t.dataset.label }; paint() } return }
      const pid = t.dataset.hspick || t.dataset.pin, rid = t.dataset.room
      const p = pid ? S.plan.pins.find(x => x.id === pid) : S.plan.rooms.find(x => x.id === rid)
      if (p) { S.sel = pid || ''; flyTo(p.pos); paint() }
      return
    }
    if (t.matches('[data-hsact]')) { const [pin, a] = t.dataset.hsact.split(':'); return act(pin, a, t.dataset.hsv) }
    if (t.matches('[data-hsdel]')) { S.plan.pins = S.plan.pins.filter(x => x.id !== t.dataset.hsdel); return savePlan() }
    if (t.matches('[data-hspindev]')) { const key = t.dataset.hspindev, d = (S.every || []).find(x => x.key === key); S.edit = true; S.placing = { kind: 'pin', pinKind: 'device', target: key, name: d ? devName(d) : '' }; return paint() }
  })
  document.addEventListener('change', e => {
    const t = e.target
    if (!t.closest?.('.hs')) return
    if (t.matches('[data-hsfile]')) upload(t.files)
    if (t.matches('[data-hsbrush]')) S.brush = Number(t.value) || 0.4
    if (t.matches('[data-hsstep]')) { S.step = Number(t.value) || 0.1; paint() }
    if (t.matches('[data-hsname]')) { const v = t.value.trim(); if (v) S.plan.names[t.dataset.hsname] = v; else delete S.plan.names[t.dataset.hsname]; savePlan() }
    if (t.matches('[data-hscolor]')) changeModel({ style: { [t.dataset.hscolor]: t.value } })
    if (t.matches('[data-hstheme]')) changeModel({ style: { theme: t.value } })
    if (t.matches('[data-hsrname]')) changeModel({ rooms: [{ id: t.dataset.hsrname, name: t.value.trim() }] })
    if (t.matches('[data-hsrfloor]')) changeModel({ rooms: [{ id: t.dataset.hsrfloor, floor: t.value }] })
    if (t.matches('[data-hsokind]')) changeModel({ objects: [{ id: t.dataset.hsokind, kind: t.value }] })
    if (t.matches('[data-hsolabel]')) changeModel({ objects: [{ id: t.dataset.hsolabel, label: t.value.trim() }] })
    if (t.matches('[data-hsolink]')) {
      const oid = t.dataset.hsolink, [kind, target] = t.value.split('|')
      S.haFor = kind === 'ha' ? oid : ''
      if (kind === 'ha') return paint()
      linkThing(oid, kind ? { kind, target } : null)
    }
    if (t.matches('[data-hsoha]')) { const v = t.value.trim(); if (v) linkThing(t.dataset.hsoha, { kind: 'ha', target: v }) }
  })
  document.addEventListener('submit', e => {
    if (!e.target.matches?.('.hs [data-hsform]')) return
    e.preventDefault()
    const f = new FormData(e.target), pl = S.placing
    if (!pl?.pos) return
    if (pl.kind === 'room') S.plan.rooms.push({ id: id('room'), name: String(f.get('name')).trim(), pos: pl.pos })
    else {
      const kind = String(f.get('kind') || 'note')
      S.plan.pins.push({ id: id('pin'), label: String(f.get('name')).trim(), kind, target: kind === 'ha' ? String(f.get('target') || '').trim() : kind === 'device' || kind === 'smart' ? pl.target || '' : '', room: String(f.get('room') || '') || roomAtPos(pl.pos), pos: pl.pos })
    }
    S.placing = null
    savePlan()
  })
  // Files dropped on the stage.
  document.addEventListener('dragover', e => { if (e.target.closest?.('.hs-stage')) e.preventDefault() })
  document.addEventListener('drop', e => { if (!e.target.closest?.('.hs-stage')) return; e.preventDefault(); upload(e.dataTransfer.files) })

  // The Assistant changes the model through the hub; the page picks that up when it is next looked at.
  async function refreshModel(force) {
    const h = await api('/api/house')
    if (!h.body) return
    const before = JSON.stringify(S.plan.model || null)
    S.plan = h.body.plan
    if (force || JSON.stringify(S.plan.model || null) !== before) drawModel()
  }

  // The Smart things list (tabs/smart.js) asks Home where a thing is, and to put one on the map.
  window.HubHome = {
    whereIs(target) {
      const p = S.plan.pins.find(x => x.kind === 'smart' && x.target === target)
      if (!p) return null
      return { pin: p.id, room: roomsList().find(r => r.id === p.room)?.name || '' }
    },
    // Back to the map, and the next click says where it is.
    place(t) {
      S.part = 'map'; S.edit = true; S.pick = null; S.erasing = false
      S.placing = { kind: 'pin', pinKind: 'smart', target: t.id, name: t.name }
      showPart()
    },
    show(target) {
      const p = S.plan.pins.find(x => x.kind === 'smart' && x.target === target)
      if (!p) return
      S.part = 'map'; S.sel = p.id
      showPart(); flyTo(p.pos)
    },
  }
  function showPart() {
    for (const b of document.querySelectorAll('[data-hspart]')) b.classList.toggle('on', b.dataset.hspart === S.part)
    const map = document.querySelector('.hs'), box = document.querySelector('.hs-things')
    if (map) map.hidden = S.part === 'things'
    if (box) { box.hidden = S.part !== 'things'; if (S.part === 'things' && window.TABS.smart) box.innerHTML = window.TABS.smart.render() }
    paint()
  }
  // For looking into the view from the browser's console when something draws wrong.
  window.__house = { S, view: () => view }
  let liveTimer = 0
  ;(window.TABS ||= {}).house = {
    title: 'Home',
    persistent: true,
    render() {
      setTimeout(async () => {
        const stage = document.querySelector('.hs-stage')
        if (!stage) return
        if (!S.loaded) await load(); else await refreshModel()
        paint()
        mountView(stage).then(paint).catch(e => { S.msg = `3D isn’t available here: ${e.message}`; paint() })
        clearInterval(liveTimer)
        liveTimer = setInterval(async () => { if (!document.querySelector('.hs')) return clearInterval(liveTimer); await pollLive(); if (!S.placing && !document.activeElement?.closest?.('.hs-side')) { await refreshModel(); paint() } }, 5000)
      })
      // Two parts: the home itself (the model, rooms, pins) and its smart things (tabs/smart.js, shown here).
      const things = S.part === 'things' && window.TABS.smart
      if (things) setTimeout(() => window.TABS.smart.render && document.querySelector('.hs-things') && (document.querySelector('.hs-things').innerHTML = window.TABS.smart.render()))
      return `<div class="hs-parts"><button type="button" data-hspart="map"${things ? '' : ' class="on"'}>Rooms and map</button>${window.TABS.smart ? `<button type="button" data-hspart="things"${things ? ' class="on"' : ''}>Smart things</button>` : ''}</div>`
        + `<div class="hs"${things ? ' hidden' : ''}><div class="hs-stage"><div class="hs-pins"></div><div class="hs-bar"></div></div><div class="hs-side"></div></div>`
        + `<div class="hs-things"${things ? '' : ' hidden'}></div>`
    },
    refresh() {},
    async load(force) { if (force || !S.loaded) await load() },
    ago: () => '',
  }
})()
