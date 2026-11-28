// Smart home: everything LocalHub can see and switch, in one list. Home Assistant brings lights, plugs, garage doors, locks,
// thermostats, speakers, cars and chargers; Kasa and Shelly plugs and Wake-on-LAN computers are added here by their address.
// The back end is smarthome.mjs. Anything that opens, unlocks, starts charging or turns on asks first, and a garage or a
// lock always does; the question is the hub's own (the same card the Assistant gets), answered here with Allow.
;(() => {
  const S = { things: [], ha: { connected: false }, local: [], at: 0, error: '', busy: '', found: null }
  const css = document.createElement('style')
  css.textContent = `
.sm-acts { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; flex: none; }
.sm-acts button { height: 30px; padding: 0 12px; border: 0; border-radius: 99px; background: var(--fill); color: var(--label); font: 600 13.5px var(--font); cursor: pointer; }
.sm-acts button.on { background: var(--blue); color: #fff; }
.sm-acts button.warn { color: var(--orange); }
.sm-acts button:disabled { opacity: .5; cursor: default; }
.sm-top { display: flex; flex-wrap: wrap; gap: 10px; margin: 0 0 18px; }
.sm-top button { height: 34px; padding: 0 14px; border: 0; border-radius: 99px; background: var(--fill); color: var(--blue); font: 600 14px var(--font); cursor: pointer; }
.sm-note { color: var(--label-2); font-size: 14px; line-height: 1.4; margin: 0 0 16px; }
.sm-form { display: grid; gap: 10px; text-align: left; }
.sm-form label { display: grid; gap: 4px; font-size: 13px; color: var(--label-2); }
.sm-form input, .sm-form select { height: 36px; padding: 0 10px; border: 0; border-radius: 9px; background: var(--fill); color: var(--label); font: 15px var(--font); }
`
  document.head.append(css)

  const GROUPS = [
    ['Doors and locks', ['garage', 'lock', 'cover']],
    ['Car and charging', ['car', 'charger']],
    ['Lights and plugs', ['light', 'switch', 'fan']],
    ['Climate', ['climate']],
    ['Speakers and TVs', ['speaker', 'media']],
    ['Computers', ['computer']],
    ['Scenes and buttons', ['scene', 'button', 'vacuum']],
    ['Sensors', ['sensor']],
  ]
  const LABEL = { on: 'On', off: 'Off', toggle: 'Switch', open: 'Open', close: 'Close', stop: 'Stop', lock: 'Lock', unlock: 'Unlock', start: 'Start', wake: 'Wake', press: 'Press', run: 'Run', play: 'Play', pause: 'Pause', dock: 'Dock' }
  const ASKS = new Set(['open', 'unlock', 'start', 'wake', 'press', 'run'])

  async function call(url, init) {
    const r = await hubFetch(url, init ? { ...init, headers: { 'content-type': 'application/json', 'x-hub': '1' } } : undefined)
    return { status: r.status, body: await r.json().catch(() => ({})) }
  }
  async function load(force) {
    if (!force && Date.now() - S.at < 4000) return
    const r = await call('/api/smart').catch(e => ({ status: 0, body: { error: e.message } }))
    if (r.status === 200) Object.assign(S, r.body, { at: Date.now(), error: '' })
    else S.error = r.body?.error || 'The smart home didn’t answer.'
    paint()
  }

  function row(t) {
    const acts = t.actions.filter(a => !['volume', 'set', 'toggle'].includes(a) || (a === 'toggle' && !t.actions.includes('on')))
    const btns = acts.map(a => `<button data-sm-act="${esc(a)}" data-sm-id="${esc(t.id)}" class="${(a === 'on' && t.on) || (a === 'off' && t.on === false && t.state === 'off') ? 'on' : ''}${ASKS.has(a) || ['garage', 'lock'].includes(t.kind) ? ' warn' : ''}"${S.busy === t.id ? ' disabled' : ''}>${esc(LABEL[a] || a)}</button>`).join('')
    const setBtn = t.actions.includes('set') ? `<button data-sm-act="set" data-sm-id="${esc(t.id)}">Set…</button>` : ''
    const from = t.source === 'ha' ? 'Home Assistant' : t.source === 'kasa' ? `Kasa · ${t.host}` : t.source === 'shelly' ? `Shelly · ${t.host}` : `Wake-on-LAN${t.host ? ` · ${t.host}` : ''}`
    const del = t.source !== 'ha' ? `<button data-sm-del="${esc(t.device)}" aria-label="Remove">✕</button>` : ''
    const dot = t.state === 'unavailable' ? 'var(--gray)' : t.on ? 'var(--green)' : 'var(--label-3, var(--gray))'
    // Where it is in the home (Home's map, tabs/house.js): its room, or a button to put it there.
    const home = window.HubHome?.whereIs?.(t.id)
    const place = window.HubHome ? (home ? `<button data-sm-show="${esc(t.id)}">${esc(home.room || 'On the map')}</button>` : `<button data-sm-place="${esc(t.id)}" data-name="${esc(t.name)}">Put on the map</button>`) : ''
    return `<div class="row" data-hay="${esc(`${t.name} ${t.kind} ${t.text} ${from}`.toLowerCase())}"><div class="row-line" style="min-height:52px"><span class="status" style="--c:${dot}"><i></i></span><span class="txt"><div class="t1">${esc(t.name)}</div><div class="t2">${esc(t.text)} · ${esc(from)}${t.error ? ` · ${esc(t.error)}` : ''}</div></span><span class="sm-acts">${btns}${setBtn}${place}${del}</span></div></div>`
  }

  function html() {
    const top = `<div class="sm-top">${S.ha.connected ? '' : '<button data-sm-connect>Connect Home Assistant</button>'}<button data-sm-add>Add a plug or computer</button><button data-sm-find>Find Kasa plugs</button></div>`
    // Home Assistant is on the network but not connected yet: say where, so connecting is one paste of a token.
    const haHere = !S.ha.connected && S.ha.found ? `<p class="sm-note" style="color:var(--label)"><b>Found Home Assistant at ${esc(S.ha.found)}.</b> Choose Connect Home Assistant and use that address, with a long-lived token from your Home Assistant profile (your name › Security).</p>` : ''
    const note = S.ha.connected ? '' : haHere || `<p class="sm-note">${esc(S.ha.error || 'Home Assistant isn’t connected.')} Home Assistant is how LocalHub reaches Alexa, garage door openers, cars and chargers, and most smart plugs and lights: connect it once with a long-lived token from your Home Assistant profile.</p>`
    const found = S.found ? group('sm-found', 'Kasa plugs on the network', '', S.found.length ? S.found.map(f => `<div class="row"><div class="row-line" style="min-height:48px"><span class="txt"><div class="t1">${esc(f.name || f.model || 'Kasa plug')}</div><div class="t2">${esc(f.host)} · ${esc(f.model)}${f.on ? ' · on' : ''}</div></span><span class="sm-acts">${S.local.some(d => d.host === f.host) ? '<button disabled>Added</button>' : `<button data-sm-addfound="${esc(f.host)}" data-name="${esc(f.name)}">Add</button>`}</span></div></div>`) : ['<div class="row"><div class="row-line"><span class="txt"><div class="t2">None answered. Newer Kasa plugs only talk to their app: add them through Home Assistant’s TP-Link integration.</div></span></div></div>']) : ''
    const groups = GROUPS.map(([title, kinds]) => group(`sm-${kinds[0]}`, title, '', S.things.filter(t => kinds.includes(t.kind)).map(row))).join('')
    const empty = S.things.length ? '' : '<p class="sm-note">Nothing here yet.</p>'
    return `${S.error ? `<p class="sm-note" style="color:var(--red)">${esc(S.error)}</p>` : ''}${top}${note}${found}${groups}${empty}`
  }
  function paint() { const el = document.querySelector('.sm'); if (el) el.innerHTML = html() }

  async function act(id, action, value) {
    S.busy = id; paint()
    try {
      let r = await call('/api/smart/act', { method: 'POST', body: JSON.stringify({ id, action, value }) })
      if (r.status === 428 && r.body?.id) {
        const t = S.things.find(x => x.id === id)
        const yes = await alertBox({ title: r.body.what || 'Allow this?', message: t ? `${t.name} · ${t.text}` : '', ok: 'Allow', danger: ['garage', 'lock'].includes(t?.kind) })
        r = await call(`/api/connections/confirm/${r.body.id}`, { method: 'POST', body: JSON.stringify({ allow: yes === true }) })
        if (yes !== true) return
      }
      if (r.status >= 400 || r.body?.ok === false) throw new Error(r.body?.error || r.body?.message || `HTTP ${r.status}`)
      hud(r.body?.message || 'Done')
    } catch (e) { showError(e) } finally { S.busy = ''; await load(true) }
  }

  async function addDevice(pre = {}) {
    const scrim = overlay(`<div class="alert-body"><h3>Add a device</h3><div class="sm-form">
      <label>Kind<select name="kind"><option value="kasa">TP-Link Kasa plug</option><option value="shelly">Shelly relay or plug</option><option value="wol">Computer (Wake-on-LAN)</option></select></label>
      <label>Name<input name="name" value="${esc(pre.name || '')}" placeholder="Desk lamp"></label>
      <label>Address on the home network<input name="host" value="${esc(pre.host || '')}" placeholder="192.168.1.40" spellcheck="false"></label>
      <label>Hardware (MAC) address, for a computer<input name="mac" placeholder="3c:22:fb:12:34:56" spellcheck="false"></label>
    </div></div><div class="alert-btns"><button data-a="no">Cancel</button><button data-a="yes" class="primary">Add</button></div>`, 'alert')
    if (pre.kind) scrim.querySelector('[name=kind]').value = pre.kind
    scrim.addEventListener('click', async e => {
      const a = e.target.closest('[data-a]')?.dataset.a
      if (a === 'no') return scrim.remove()
      if (a !== 'yes') return
      const v = n => scrim.querySelector(`[name=${n}]`).value.trim()
      const r = await call('/api/smart/devices', { method: 'POST', body: JSON.stringify({ kind: v('kind'), name: v('name'), host: v('host') || undefined, mac: v('mac') || undefined }) })
      if (r.status !== 200) return showError(new Error(r.body?.error || `HTTP ${r.status}`))
      scrim.remove(); hud('Added'); load(true)
    })
  }

  document.addEventListener('click', async e => {
    if (!e.target.closest?.('.sm')) return
    const b = e.target.closest('button')
    if (!b) return
    if (b.dataset.smConnect !== undefined) return window.HUB_CONNECT?.('homeassistant')
    if (b.dataset.smAdd !== undefined) return addDevice()
    if (b.dataset.smAddfound) return addDevice({ kind: 'kasa', host: b.dataset.smAddfound, name: b.dataset.name })
    if (b.dataset.smFind !== undefined) { b.disabled = true; const r = await call('/api/smart/discover'); S.found = r.body?.kasa || []; return paint() }
    if (b.dataset.smDel) {
      if (!(await alertBox({ title: 'Remove this device?', message: 'It stays on your network; LocalHub just stops showing it.', ok: 'Remove', danger: true }))) return
      await call(`/api/smart/devices/${b.dataset.smDel}`, { method: 'DELETE' }); return load(true)
    }
    if (b.dataset.smAct === 'set') {
      const t = S.things.find(x => x.id === b.dataset.smId)
      const v = await alertBox({ title: `Set ${t?.name || 'it'} to`, message: 'Degrees', value: String(t?.setTo ?? 70) })
      if (v != null) act(b.dataset.smId, 'set', Number(v))
      return
    }
    if (b.dataset.smAct) act(b.dataset.smId, b.dataset.smAct)
    if (b.dataset.smPlace) window.HubHome?.place?.({ id: b.dataset.smPlace, name: b.dataset.name })
    if (b.dataset.smShow) window.HubHome?.show?.(b.dataset.smShow)
  })

  let timer = 0
  ;(window.TABS ||= {}).smart = {
    title: 'Smart home',
    search: 'Search the smart home',
    render() {
      // Shown inside Home too, where nothing else loads it: what it knows now, then fresh.
      setTimeout(() => {
        paint(); load()
        clearInterval(timer)
        timer = setInterval(() => { if (!document.querySelector('.sm')) return clearInterval(timer); if (!S.busy && !document.querySelector('.scrim')) load(true) }, 8000)
      })
      return '<div class="sm"></div>'
    },
    load,
    ago: () => '',
  }
})()
