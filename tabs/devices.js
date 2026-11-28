// Devices: every device you have, and every way it reaches the hub: your tailnets (Tailscale, Headscale, WireGuard,
// ZeroTier), LocalHub pairing and the home network. One device shows once, with all its addresses together.
// Name a device, see when it was last here, un-pair or forget it, and connect a new one. The back end is devices.mjs.
// Nothing here changes a tailnet: adding to it, removing from it and switching between tailnets open Tailscale's own pages.
;(() => {
  const S = { devices: null, networks: [], hubUrls: [], tools: {}, at: 0, error: '', showHidden: false }
  const css = document.createElement('style')
  css.textContent = `
.dv-big { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; margin: 0 0 22px; }
.dv-open { display: flex; align-items: center; gap: 14px; padding: 16px 18px; border: 0; border-radius: 16px; background: var(--surface); color: var(--label); text-align: left; font: inherit; cursor: pointer; }
.dv-open:hover { background: var(--fill-2, rgba(255,255,255,.12)); }
.dv-open svg { flex: none; width: 34px; height: 34px; padding: 8px; border-radius: 10px; background: var(--fill); stroke: currentColor; fill: none; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
.dv-open b { display: block; font-size: 17px; font-weight: 600; letter-spacing: -0.022em; }
.dv-open span { display: block; font-size: 13px; color: var(--label-2); letter-spacing: -0.006em; }
.dv-nets { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; margin: 0 0 22px; }
.dv-net { background: var(--surface); border-radius: 14px; padding: 14px 16px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.dv-net.off { opacity: .62; }
.dv-net .k { font-size: 13px; color: var(--label-2); letter-spacing: -0.006em; text-transform: uppercase; }
.dv-net .n { font-size: 17px; font-weight: 600; letter-spacing: -0.022em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dv-net .s { font-size: 13px; color: var(--label-2); letter-spacing: -0.006em; overflow-wrap: anywhere; }
.dv-net a { color: var(--blue); font-size: 13px; font-weight: 600; text-decoration: none; margin-top: 4px; align-self: flex-start; }
.dv-actions { display: flex; flex-wrap: wrap; gap: 10px; margin: 0 0 22px; }
.dv-dot { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--gray); }
.dv-dot.on { background: var(--green); }
.dv-chips { display: flex; flex-wrap: wrap; gap: 4px 6px; margin-top: 3px; }
.dv-chip { font-size: 12px; line-height: 18px; padding: 0 7px; border-radius: 99px; background: var(--fill); color: var(--label-2); white-space: nowrap; }
.dv-chip.on { color: var(--label); }
.dv-seen { flex: none; color: var(--label-2); font-size: 13px; letter-spacing: -0.006em; text-align: right; }
.dv-sec { display: flex; flex-direction: column; gap: 8px; margin: 0 0 20px; }
.dv-sec h3 { margin: 0; font-size: 13px; font-weight: 400; text-transform: uppercase; letter-spacing: -0.006em; color: var(--label-2); }
.dv-card { background: var(--fill); border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; font-size: 15px; letter-spacing: -0.016em; }
.dv-card .t2 { color: var(--label-2); font-size: 13px; letter-spacing: -0.006em; overflow-wrap: anywhere; }
.dv-card code, .dv-help code { font: 13px ui-monospace, "SF Mono", Menlo, Consolas, monospace; user-select: all; overflow-wrap: anywhere; }
.dv-name { width: 100%; height: 40px; padding: 0 12px; border: 0; border-radius: 10px; background: var(--fill); color: var(--label); font: 15px var(--font); letter-spacing: -0.016em; }
.dv-name:focus, .dv-sel:focus { outline: 0; box-shadow: 0 0 0 3.5px color-mix(in srgb, var(--blue) 30%, transparent); }
.dv-sel { height: 36px; max-width: 100%; padding: 0 10px; border: 0; border-radius: 8px; background: var(--fill); color: var(--label); font: 15px var(--font); }
.dv-row2 { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.dv-help { margin: 0; font-size: 15px; line-height: 1.4; letter-spacing: -0.016em; color: var(--label-2); }
.dv-help a { color: var(--blue); text-decoration: none; font-weight: 600; }
.dv-help ol { margin: 6px 0 0; padding-left: 22px; display: flex; flex-direction: column; gap: 6px; }
.dv-qrs { display: flex; flex-wrap: wrap; gap: 12px; }
.dv-qr { width: 168px; display: flex; flex-direction: column; gap: 6px; align-items: center; font-size: 12px; color: var(--label-2); text-align: center; overflow-wrap: anywhere; }
.dv-qr img, .dv-qr .svg { width: 168px; height: 168px; background: #fff; border-radius: 10px; display: block; }
.dv-qr .svg svg { width: 100%; height: 100%; display: block; }
.dv-code { font: 600 28px var(--display); letter-spacing: .08em; text-align: center; padding: 12px; border-radius: 12px; background: var(--fill); user-select: all; }
.dv-msg { font-size: 15px; padding: 10px 14px; border-radius: 12px; background: var(--fill); color: var(--label-2); }
`
  document.head.append(css)

  const NET = { tailscale: 'Tailscale', headscale: 'Headscale', wireguard: 'WireGuard', zerotier: 'ZeroTier', lan: 'Home network', paired: 'LocalHub' }
  const KIND = { phone: 'Phone', tablet: 'Tablet', computer: 'Computer', laptop: 'Laptop', server: 'Server', tv: 'TV', router: 'Router', device: 'Device' }
  const ADMIN = 'https://login.tailscale.com/admin/machines'
  const here = () => typeof env !== 'undefined' && env === 'devices'
  const repaint = () => { if (here()) render() }
  const byKey = k => S.devices?.find(d => d.key === k || d.keys.includes(k))

  async function load(force) {
    if (S.devices && !force && Date.now() - S.at < 10e3) return
    try {
      const r = await api(`/api/devices${force ? '?fresh=1' : ''}`)
      Object.assign(S, { devices: r.devices, networks: r.networks, hubUrls: r.hubUrls || [], tools: r.tools || {}, at: Date.now(), error: '' })
    } catch (e) { S.error = e.message }
    repaint()
  }
  const post = async (p, body) => { const r = await api(`/api/devices/${p}`, body); await load(true); return r }

  const seen = t => {
    if (!t) return 'Not seen yet'
    const s = (Date.now() - t) / 1000
    if (s < 90) return 'Here now'
    if (s < 3600) return `${Math.round(s / 60)} min ago`
    if (s < 86400) return `${Math.round(s / 3600)} h ago`
    if (s < 2 * 86400) return 'Yesterday'
    if (s < 30 * 86400) return `${Math.round(s / 86400)} days ago`
    return new Date(t).toLocaleDateString()
  }
  const chip = v => `<span class="dv-chip${v.online ? ' on' : ''}">${esc(v.net === 'paired' ? 'Paired' : v.net === 'lan' ? `Home ${v.address}` : `${NET[v.net] || v.net} ${v.address || ''}`.trim())}</span>`
  const title = d => d.name || (d.via.find(v => v.net === 'lan')?.how ? 'A phone or laptop' : `Unnamed ${(KIND[d.kind] || 'device').toLowerCase()}`)

  const row = d => `<div class="row" data-hay="${esc([d.name, d.own, d.os, KIND[d.kind], ...d.via.flatMap(v => [v.address, v.dns, v.mac, NET[v.net], v.network])].filter(Boolean).join(' ').toLowerCase())}"><button class="row-line tap" data-dv="${esc(d.key)}">
    <i class="dv-dot${d.online ? ' on' : ''}" aria-label="${d.online ? 'Online' : 'Offline'}"></i>
    <span class="txt"><div class="t1">${esc(title(d))}${d.here ? ' <span class="dv-chip">This computer</span>' : ''}</div>
    <div class="t2">${esc([KIND[d.kind], d.os && d.os !== KIND[d.kind] ? d.os : ''].filter(Boolean).join(' · '))}</div>
    <div class="dv-chips">${d.via.map(chip).join('')}</div></span>
    <span class="dv-seen">${d.online ? 'Online' : esc(seen(d.lastSeen))}</span></button></div>`

  const netCard = n => {
    const kind = NET[n.kind] || n.kind
    let sub = '', link = ''
    if (n.kind === 'tailscale' || n.kind === 'headscale') {
      sub = n.current ? `${n.online} of ${n.count} online${n.address ? ` · this computer ${n.address}` : ''}${n.account ? ` · ${n.account}` : ''}${n.hubOn === false ? ' · the hub isn’t answering on it yet (Settings, access “tailnet”)' : ''}` : `${n.account} · signed in on this computer, not in use. Switch to it in the Tailscale app to see its devices.`
      if (n.kind === 'tailscale' && n.current) link = `<a href="${ADMIN}" target="_blank" rel="noopener noreferrer">Open the Tailscale admin page</a>`
    } else if (n.kind === 'lan') sub = `${n.count} seen by the router${n.address ? ` · this computer ${n.address}` : ''}${n.hubOn ? '' : ' · the hub answers only on this computer'}`
    else if (n.kind === 'paired') sub = n.locked ? 'Open this page on the hub computer or a paired device to see them' : `${n.count} paired · ${n.online} active in the last 5 min`
    else if (n.kind === 'wireguard') sub = `${n.online} of ${n.count} peers connected`
    else if (n.kind === 'zerotier') sub = `${n.state || ''}${n.address ? ` · this computer ${n.address}` : ''}`
    return `<div class="dv-net${n.current ? '' : ' off'}"><span class="k">${esc(n.kind === 'lan' ? 'Wi-Fi and Ethernet' : kind)}</span><span class="n">${esc(n.kind === 'lan' ? 'Home network' : n.kind === 'paired' ? 'Paired devices' : n.name)}</span><span class="s">${esc(sub)}</span>${n.state && n.state !== 'Running' && n.current && n.kind !== 'zerotier' && n.kind !== 'wireguard' ? `<span class="s">Tailscale says: ${esc(n.state)}</span>` : ''}${link}</div>`
  }

  function page() {
    if (S.error && !S.devices) return `<div class="notice err">Couldn’t load devices: ${esc(S.error)}</div>`
    if (!S.devices) return '<div class="notice">Looking for your devices…</div>'
    const shown = S.devices.filter(d => !d.hidden)
    const hidden = S.devices.filter(d => d.hidden)
    const on = shown.filter(d => d.online), off = shown.filter(d => !d.online)
    const notes = (S.tools.notes || []).map(n => `<div class="notice">${esc(n)}</div>`).join('')
    const noTs = S.tools.tailscale === false ? '<div class="notice">Tailscale isn’t installed on this computer, so no tailnet shows here. <a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">Get Tailscale</a></div>' : ''
    // The TV and the phone first: each opens its own panel (in tvlook.js) for setting up, mirroring and the remote.
    const big = window.HubPanels ? `<div class="dv-big">
      <button class="dv-open" data-dv-panel="tv"><svg viewBox="0 0 24 24"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg><div><b>TV</b><span>See the TV, use it as a remote, set one up</span></div></button>
      <button class="dv-open" data-dv-panel="phone"><svg viewBox="0 0 24 24"><rect x="6.5" y="2.5" width="11" height="19" rx="2.4"/><path d="M11 18.5h2"/></svg><div><b>Phone</b><span>LocalHub on your phone, and pairing it</span></div></button>
    </div>` : ''
    return `<div class="dv-page">${big}<div class="dv-nets">${S.networks.map(netCard).join('')}</div>${noTs}${notes}
      <div class="dv-actions"><button class="hw-btn solid" data-dv-connect>Connect a Device</button><button class="hw-btn" data-dv-refresh>Look Again</button>${hidden.length ? `<button class="hw-btn" data-dv-hidden>${S.showHidden ? 'Hide' : 'Show'} Forgotten (${hidden.length})</button>` : ''}</div>
      ${group('dv-on', 'Online', '', on.map(row))}${group('dv-off', 'Offline', '', off.map(row))}${S.showHidden ? group('dv-hidden', 'Forgotten', 'These stay off the list until you show them again.', hidden.map(row)) : ''}
      ${!shown.length ? '<div class="notice">No devices yet. Connect one to see it here.</div>' : ''}</div>`
  }

  // ---------- one device ----------
  function openDevice(key) {
    const d = byKey(key)
    if (!d) return
    const sheet = window.HUB_SHEET({ title: title(d), onClose: repaint })
    paintDevice(sheet, d.key)
  }
  function paintDevice(sheet, key) {
    const d = byKey(key)
    if (!d) return sheet.close()
    const h2 = sheet.el.querySelector('.hw-sh-head h2')
    if (h2) h2.textContent = title(d)
    const tail = d.via.filter(v => v.net === 'tailscale' || v.net === 'headscale' || v.net === 'wireguard')
    const others = S.devices.filter(x => x.key !== d.key && !x.here)
    const conn = v => {
      const lines = []
      if (v.net === 'paired') lines.push(`Paired ${v.since ? new Date(v.since).toLocaleDateString() : ''}`.trim(), v.address ? `Last came from ${v.address}` : '', `Last used ${seen(v.lastSeen).toLowerCase()}`)
      else if (v.net === 'lan') lines.push(v.mac ? `Hardware address ${v.mac}` : '', v.how)
      else lines.push(v.dns, v.how, v.online ? '' : `Last seen ${seen(v.lastSeen).toLowerCase()}`, v.exitNode ? 'Used as this computer’s exit node' : '', v.keyExpiry && v.keyExpiry - Date.now() < 14 * 86400e3 ? `Its Tailscale key runs out ${new Date(v.keyExpiry).toLocaleDateString()}` : '')
      return `<div class="dv-card"><div class="dv-row2"><i class="dv-dot${v.online ? ' on' : ''}"></i><b>${esc(v.net === 'lan' ? 'Home network' : v.net === 'paired' ? 'Paired with LocalHub' : `${NET[v.net] || v.net} · ${v.network}`)}</b></div>${v.address && v.net !== 'paired' ? `<code>${esc(v.address)}</code>` : ''}${lines.filter(Boolean).map(l => `<span class="t2">${esc(l)}</span>`).join('')}${d.keys.length > 1 && !d.here ? `<div class="dv-row2"><button class="hw-btn" data-dv-split="${esc(v.key)}">Not the same device</button></div>` : ''}</div>`
    }
    sheet.body.innerHTML = `
      <div class="dv-sec"><h3>Name</h3><div class="dv-row2"><input class="dv-name" data-dv-name value="${esc(d.named ? d.name : '')}" placeholder="${esc(d.own || 'Give it a name')}" maxlength="40" aria-label="Name" autocomplete="off" style="flex:1"><button class="hw-btn solid" data-dv-savename>Save</button></div>
        <p class="dv-help">${d.online ? 'Online now.' : `Last seen ${esc(seen(d.lastSeen).toLowerCase())}.`}${d.os ? ` ${esc(d.os)}.` : ''}</p></div>
      <div class="dv-sec"><h3>How it reaches the hub</h3>${d.via.map(conn).join('')}</div>
      ${d.here ? '' : `<div class="dv-sec"><h3>Same device as</h3><p class="dv-help">If this shows twice, put the two together.</p><div class="dv-row2"><select class="dv-sel" data-dv-joinwith><option value="">Pick a device…</option>${others.map(x => `<option value="${esc(x.key)}">${esc(title(x))}${x.via[0]?.address ? ` · ${esc(x.via[0].address)}` : ''}</option>`).join('')}</select><button class="hw-btn" data-dv-join>Put Together</button></div></div>`}
      ${d.here ? '' : `<div class="dv-sec"><h3>Remove</h3>
        ${d.paired ? '<p class="dv-help">Un-pair signs it out of LocalHub. To use the hub again it needs a new code.</p>' : ''}
        ${tail.length ? `<p class="dv-help">${d.paired || d.via.some(v => v.net === 'lan') ? `It stays on ${esc([...new Set(tail.map(v => NET[v.net]))].join(' and '))}: the hub never changes your tailnet.` : 'The hub never changes your tailnet.'} To take it off ${esc([...new Set(tail.map(v => NET[v.net]))].join(' and '))}, remove it on ${tail.some(v => v.net === 'tailscale') ? `<a href="${ADMIN}" target="_blank" rel="noopener noreferrer">the Tailscale admin page</a>` : 'the server that runs that network'}.</p>` : ''}
        <div class="dv-row2">${d.paired ? '<button class="hw-btn red" data-dv-forget>Un-pair</button>' : d.hidden ? '<button class="hw-btn" data-dv-restore>Show Again</button>' : d.via.some(v => v.net === 'lan') ? '<button class="hw-btn red" data-dv-forget>Forget</button>' : ''}</div></div>`}`
    sheet.body.onclick = async e => {
      const t = e.target.closest('button')
      if (!t) return
      try {
        if ('dvSavename' in t.dataset) { await post('name', { key: d.key, name: sheet.body.querySelector('[data-dv-name]').value }); hud('Saved') }
        else if (t.dataset.dvSplit) { await post('split', { key: t.dataset.dvSplit }); hud('Shown apart') }
        else if ('dvJoin' in t.dataset) {
          const other = sheet.body.querySelector('[data-dv-joinwith]').value
          if (!other) return hud('Pick a device first')
          await post('join', { a: d.key, b: other }); hud('Put together')
        } else if ('dvRestore' in t.dataset) { await post('restore', { key: d.key }); hud('Back on the list') }
        else if ('dvForget' in t.dataset) {
          const ok = await alertBox({ title: d.paired ? `Un-pair ${title(d)}?` : `Forget ${title(d)}?`, message: d.paired ? 'It is signed out of LocalHub and needs a new code to come back.' : 'It comes off this list. If it joins the home network again it stays hidden until you show it.', ok: d.paired ? 'Un-pair' : 'Forget', danger: true })
          if (!ok) return
          const r = await post('forget', { key: d.key })
          hud(r.stillOn?.length ? `Un-paired · still on ${r.stillOn.join(', ')}` : d.paired ? 'Un-paired' : 'Forgotten')
          if (!byKey(d.key)) return sheet.close()
        } else return
        paintDevice(sheet, byKey(d.key)?.key || d.key)
      } catch (err) { showError(err) }
    }
    sheet.body.querySelector('[data-dv-name]')?.addEventListener('keydown', e => { if (e.key === 'Enter') sheet.body.querySelector('[data-dv-savename]').click() })
  }

  // ---------- connect a new device ----------
  const qr = (text, label) => `<div class="dv-qr"><img alt="QR code for ${esc(label)}" src="/api/devices/qr?text=${encodeURIComponent(text)}"><span>${esc(label)}</span></div>`
  function openConnect() {
    const sheet = window.HUB_SHEET({ title: 'Connect a Device', onClose: repaint })
    const ts = S.networks.find(n => (n.kind === 'tailscale' || n.kind === 'headscale') && n.current)
    const lan = S.networks.find(n => n.kind === 'lan')
    const tsUrls = S.hubUrls.filter(u => /\/\/(100\.|[^/]*\.ts\.net)/.test(u))
    const lanUrls = S.hubUrls.filter(u => /\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(u))
    sheet.body.innerHTML = `
      <div class="dv-sec"><h3>1 · Put it on your tailnet</h3>
        ${ts ? `<p class="dv-help">So it reaches the hub from anywhere, not just at home.</p><ol class="dv-help">
          <li>Install Tailscale on it: scan this, or go to <a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">tailscale.com/download</a>.</li>
          ${ts.kind === 'headscale' ? `<li>Sign in to your own server: <code>tailscale up --login-server ${esc(ts.control)}</code></li>` : `<li>Sign in with the same account${ts.account ? ` (<b>${esc(ts.account)}</b>)` : ''}. It joins <b>${esc(ts.name)}</b> on its own.</li>
          <li>For someone else’s device, invite them from <a href="https://login.tailscale.com/admin/users" target="_blank" rel="noopener noreferrer">Users on the admin page</a>, or share one machine from <a href="${ADMIN}" target="_blank" rel="noopener noreferrer">Machines</a>.</li>`}
          <li>It shows here as soon as Tailscale sees it.</li></ol>
          <div class="dv-qrs">${qr('https://tailscale.com/download', 'Get Tailscale')}${tsUrls.slice(0, 1).map(u => qr(u, `Open the hub: ${u.replace(/^https?:\/\//, '')}`)).join('')}</div>
          ${ts.hubOn === false ? '<p class="dv-help">The hub isn’t answering on the tailnet yet: set access to “tailnet” in Settings.</p>' : ''}`
        : '<p class="dv-help">Tailscale isn’t running on this computer. <a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">Get Tailscale</a> here first, then on the new device.</p>'}
      </div>
      <div class="dv-sec"><h3>2 · Pair it with LocalHub</h3>
        <p class="dv-help">Pairing signs it in to the hub, with no passcode to type again. On the new device, open the hub and enter the code, or scan.</p>
        <div data-dv-pairout></div><div class="dv-row2"><button class="hw-btn solid" data-dv-pair>Make a Code</button></div>
      </div>
      <div class="dv-sec"><h3>At home only</h3>
        ${lanUrls.length ? `<p class="dv-help">On the home Wi-Fi it can open the hub straight away:</p><div class="dv-qrs">${lanUrls.slice(0, 2).map(u => qr(u, u.replace(/^https?:\/\//, ''))).join('')}</div>` : `<p class="dv-help">The hub answers only on this computer${lan?.address ? ` (its home address is ${esc(lan.address)})` : ''}. Add the home address in Settings to open it from other devices on the Wi-Fi.</p>`}
      </div>`
    sheet.body.onclick = async e => {
      const t = e.target.closest('[data-dv-pair]')
      if (!t) return
      const out = sheet.body.querySelector('[data-dv-pairout]')
      try {
        const r = await api('/api/pair/start', { urls: S.hubUrls.filter(u => !/^https:/.test(u)) })
        const mins = Math.max(1, Math.round((r.expires - Date.now()) / 60e3))
        out.innerHTML = `<div class="dv-code">${esc(r.code.replace(/(.{4})/, '$1 '))}</div><p class="dv-help">Good for ${mins} minutes. On the device, open the hub’s <code>/pair</code> page and enter it, or scan one of these.</p>
          <div class="dv-qrs">${r.qrSvg ? `<div class="dv-qr"><div class="svg">${r.qrSvg}</div><span>LocalHub app</span></div>` : ''}${(r.links || []).map(l => `<div class="dv-qr"><div class="svg">${l.qrSvg}</div><span>${esc(l.url.replace(/^https?:\/\//, ''))}</span></div>`).join('')}</div>`
        t.textContent = 'Make a New Code'
        clearInterval(sheet._poll)
        // When the code is used, the new device shows up in the list.
        const before = S.networks.find(n => n.kind === 'paired')?.count || 0
        sheet._poll = setInterval(async () => {
          if (!document.body.contains(sheet.el)) return clearInterval(sheet._poll)
          await load(true)
          if ((S.networks.find(n => n.kind === 'paired')?.count || 0) > before) { clearInterval(sheet._poll); out.innerHTML = '<div class="dv-msg">Paired. It’s on your list now.</div>' }
        }, 4000)
      } catch (err) { out.innerHTML = `<div class="dv-msg">${esc(err.status === 401 ? 'Make codes on the hub computer, or on a device that is already paired.' : err.message)}</div>` }
    }
  }

  document.addEventListener('click', e => {
    const t = (e.composedPath?.()[0] || e.target).closest?.('[data-dv], [data-dv-connect], [data-dv-refresh], [data-dv-hidden], [data-dv-panel]')
    if (!t || !t.closest('.dv-page')) return
    if (t.dataset.dv) openDevice(t.dataset.dv)
    else if ('dvConnect' in t.dataset) openConnect()
    else if ('dvRefresh' in t.dataset) { hud('Looking…'); load(true) }
    else if (t.dataset.dvPanel) window.HubPanels?.[t.dataset.dvPanel]?.()
    else if ('dvHidden' in t.dataset) { S.showHidden = !S.showHidden; repaint() }
  })

  let timer = 0
  ;(window.TABS ||= {}).devices = {
    title: 'Devices',
    search: 'Search devices',
    render() {
      clearInterval(timer)
      timer = setInterval(() => { if (!here()) return clearInterval(timer); if (!document.querySelector('.scrim')) load() }, 15e3)
      return page()
    },
    async load(force) { await load(force) },
    ago: () => (S.at ? ago(S.at) : ''),
  }
})()
