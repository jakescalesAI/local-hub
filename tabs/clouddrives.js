// Cloud Drives: the sheet where cloud drives are connected and disconnected, opened from the Files tab (window.HUB_CLOUD.open()).
// Drives this computer already syncs (OneDrive, Dropbox, Google Drive for desktop, iCloud for Windows) are found by themselves
// and can be shown or hidden; Google Drive, OneDrive, Dropbox and WebDAV can also be signed in to directly.
// A key or password typed here goes to the hub once and is never shown again (cloud-drives.mjs).
;(() => {
  const css = document.createElement('style')
  css.textContent = `
.cd-form { display: flex; flex-direction: column; gap: 14px; }
.cd-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--label-2); }
.cd-field input { width: 100%; height: 40px; padding: 0 12px; border: 0; border-radius: 10px; background: var(--fill); color: var(--label); font: 15px var(--font); }
.cd-field input:focus { outline: 0; box-shadow: 0 0 0 3.5px color-mix(in srgb, var(--blue) 30%, transparent); }
.cd-help { margin: 0; font-size: 14px; line-height: 1.4; color: var(--label-2); overflow-wrap: anywhere; }
.cd-help a, .cd-steps a { color: var(--blue); text-decoration: none; }
.cd-steps { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; font-size: 14px; line-height: 1.4; color: var(--label-2); overflow-wrap: anywhere; }
.cd-msg { font-size: 15px; line-height: 1.35; padding: 11px 14px; border-radius: 12px; background: var(--fill); overflow-wrap: anywhere; }
.cd-msg:empty { display: none; } .cd-msg.good { color: color-mix(in srgb, var(--green) 72%, var(--label)); } .cd-msg.bad { color: var(--red); }
.cd-code { font: 600 28px var(--display); letter-spacing: .08em; text-align: center; padding: 14px; border-radius: 12px; background: var(--fill); user-select: all; }
.cd-row { display: flex; align-items: center; gap: 12px; min-height: 48px; }
.cd-row + .cd-row { border-top: .5px solid var(--sep); }
.cd-row svg { flex: none; width: 24px; height: 24px; color: var(--label-2); }
.cd-row .t { flex: 1; min-width: 0; } .cd-row b { display: block; font-size: 15px; font-weight: 600; } .cd-row small { display: block; font-size: 13px; color: var(--label-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-row .hw-btn { flex: none; }
.cd-sec h3 { margin: 0 0 6px; font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: var(--label-2); }
.cd-add { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.cd-add button { display: flex; align-items: center; gap: 10px; height: 48px; padding: 0 14px; border-radius: 14px; background: var(--fill); font-size: 15px; font-weight: 600; color: var(--label); }
.cd-add svg { width: 22px; height: 22px; }
`
  document.head.append(css)

  const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const IC = {
    gdrive: '<path d="M8.6 3.5h6.8l6.1 10.6-3.4 5.9H5.9l-3.4-5.9z"/><path d="M8.6 3.5l6.1 10.6h6.8M15.4 3.5 9.3 14.1 5.9 20M2.5 14.1h12.2"/>',
    onedrive: '<path d="M6.5 19h11.5a3.5 3.5 0 0 0 .5-7 5.5 5.5 0 0 0-10.4-1.6A4.3 4.3 0 0 0 6.5 19z"/><path d="M4.6 13.7A4 4 0 0 1 9 9.4"/>',
    dropbox: '<path d="M7 4l5 3.2-5 3.2-5-3.2zM17 4l5 3.2-5 3.2-5-3.2zM2 13.6l5-3.2 5 3.2-5 3.2zM12 13.6l5-3.2 5 3.2-5 3.2zM7.5 18.6 12 21.4l4.5-2.8"/>',
    icloud: '<path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 11.6 3.5 3.5 0 0 0 7 18.5z"/>',
    box: '<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
    webdav: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.6 3.5 5.4 3.5 8.5s-1.1 5.9-3.5 8.5c-2.4-2.6-3.5-5.4-3.5-8.5s1.1-5.9 3.5-8.5z"/>',
  }
  const icon = c => svg(IC[c] || IC.icloud)
  const linked = t => esc(t).replace(/https:\/\/[^\s<]*[^\s<.,;:)]/g, u => `<a target="_blank" rel="noopener noreferrer" href="${u}">${u.replace(/^https:\/\//, '').replace(/\/$/, '')}</a>`)
  let data = null, sheet = null, timer = 0

  // The Files tab picks up a change at once.
  function refreshFiles() {
    if (typeof filesApi !== 'function') return
    filesApi('drives', '', { path: '' }).then(l => { drives = l.entries; if (env === 'drives') render() }, () => {})
  }
  const stop = () => { clearTimeout(timer); timer = 0 }

  async function open() {
    sheet = window.HUB_SHEET({ title: 'Cloud Drives', onClose: () => { stop(); sheet = null; refreshFiles() } })
    sheet.body.innerHTML = '<p class="cd-help">Looking…</p>'
    sheet.foot.hidden = true
    await reload()
  }
  async function reload() {
    try { data = await api('/api/clouddrives') } catch (e) { if (sheet) sheet.body.innerHTML = `<div class="cd-msg bad">${esc(e.message)}</div>`; return }
    if (sheet) home()
  }

  function home() {
    stop()
    const { body, foot } = sheet
    foot.hidden = true
    const found = data.found.map(f => `<div class="cd-row">${icon(f.cloud)}<span class="t"><b>${esc(f.label)}</b><small title="${esc(f.where)}">${esc(f.where)}</small></span><button type="button" class="hw-btn ${f.shown ? '' : 'tint'}" data-show="${esc(f.id)}" data-on="${f.shown ? '' : '1'}">${f.shown ? 'Hide' : 'Show in Files'}</button></div>`).join('')
    const on = data.connected.map(c => `<div class="cd-row">${icon(c.provider)}<span class="t"><b>${esc(c.label)}</b><small>${esc(c.error || c.account || c.name)}</small></span><button type="button" class="hw-btn" data-rename="${esc(c.id)}">Rename</button><button type="button" class="hw-btn red" data-remove="${esc(c.id)}">Disconnect</button></div>`).join('')
    body.innerHTML = `
      <section class="cd-sec"><h3>On this computer</h3>${found || '<p class="cd-help">No cloud drive app is syncing to this computer. Installing OneDrive, Dropbox, Google Drive for desktop or iCloud for Windows makes its drive show up here by itself.</p>'}</section>
      <section class="cd-sec"><h3>Signed in</h3>${on || '<p class="cd-help">None yet. Sign in to a drive the hub can reach even when its app isn’t installed here.</p>'}</section>
      <section class="cd-sec"><h3>Add a drive</h3><div class="cd-add">${data.providers.map(p => `<button type="button" data-add="${esc(p.id)}">${icon(p.id)}<span>${esc(p.name)}</span></button>`).join('')}</div>
      <p class="cd-help" style="margin-top:10px">iCloud Drive has no way in for other apps, so it shows up through iCloud for Windows (or the Finder on a Mac).</p></section>
      <div class="cd-msg" role="status"></div>`
    body.onclick = async e => {
      const t = e.target.closest('button')
      if (!t) return
      const msg = body.querySelector('.cd-msg')
      try {
        if (t.dataset.add) return form(data.providers.find(p => p.id === t.dataset.add))
        if (t.dataset.show) { t.disabled = true; await api('/api/clouddrives/show', { id: t.dataset.show, shown: !!t.dataset.on }); refreshFiles(); return reload() }
        if (t.dataset.rename) {
          const c = data.connected.find(x => x.id === t.dataset.rename)
          const label = await alertBox({ title: 'Name in Files', value: c.label, ok: 'Save' })
          if (!label) return
          await api('/api/clouddrives/rename', { id: c.id, label }); refreshFiles(); return reload()
        }
        if (t.dataset.remove) {
          const c = data.connected.find(x => x.id === t.dataset.remove)
          if (!(await alertBox({ title: `Disconnect ${c.label}?`, message: 'It leaves the Files tab and the hub forgets its sign-in. Nothing on the drive changes.', ok: 'Disconnect', danger: true }))) return
          await api('/api/clouddrives/remove', { id: c.id }); hud(`${c.label} disconnected`); refreshFiles(); return reload()
        }
      } catch (err) { msg.className = 'cd-msg bad'; msg.textContent = err.message }
    }
  }

  function form(p) {
    stop()
    const { body, foot } = sheet
    body.innerHTML = `<div class="cd-form">
      <p class="cd-help">${p.sign === 'basic' ? 'The address, user name and password of your WebDAV server.' : `The hub signs in with your own ${esc(p.name)} app, so nothing goes through anyone else. Set one up once:`}</p>
      <ol class="cd-steps">${p.steps.map(s => `<li>${linked(s)}</li>`).join('')}</ol>
      ${p.sign === 'oauth' ? `<p class="cd-help">Redirect URI: <b style="user-select:all">${esc(data.redirectUri)}</b></p>` : ''}
      ${p.note ? `<p class="cd-help">${esc(p.note)}</p>` : ''}
      ${p.fields.map(f => `<label class="cd-field">${esc(f.label)}${f.optional ? ' (optional)' : ''}<input data-f="${esc(f.name)}" type="${f.secret ? 'password' : 'text'}" placeholder="${esc(f.placeholder)}" autocomplete="off" spellcheck="false"></label>`).join('')}
    </div><div class="cd-msg" role="status"></div>`
    foot.hidden = false
    foot.innerHTML = `<button type="button" class="hw-btn" data-do="back">Back</button><button type="button" class="hw-btn solid" data-do="go">${p.sign === 'basic' ? 'Connect' : 'Sign In'}</button>`
    body.querySelector('input')?.focus()
    const msg = body.querySelector('.cd-msg')
    foot.onclick = async e => {
      const what = e.target.closest('[data-do]')?.dataset.do
      if (what === 'back') return home()
      if (what !== 'go') return
      const b = e.target.closest('button')
      b.disabled = true
      msg.className = 'cd-msg'; msg.textContent = ''
      try {
        const fields = Object.fromEntries([...body.querySelectorAll('[data-f]')].map(i => [i.dataset.f, i.value.trim()]))
        const r = await api('/api/clouddrives/add', { provider: p.id, fields })
        if (r.state === 'done') return finished(r)
        waiting(p, r)
      } catch (err) { msg.className = 'cd-msg bad'; msg.textContent = err.message; b.disabled = false }
    }
  }

  // The sign-in happens on the service's own page; this waits for it, and takes the address it landed on if it couldn't come back here.
  function waiting(p, f) {
    const { body, foot } = sheet
    if (f.userCode) {
      body.innerHTML = `<p class="cd-help">Open <a target="_blank" rel="noopener noreferrer" href="${esc(f.verifyUrl)}">${esc(f.verifyUrl.replace(/^https:\/\//, ''))}</a> and type this code, then sign in to the account whose ${esc(p.name)} you want here.</p><div class="cd-code">${esc(f.userCode)}</div><div class="cd-msg" role="status">Waiting for you to sign in…</div>`
    } else {
      body.innerHTML = `<p class="cd-help">A ${esc(p.name)} sign-in page opened in a new tab. Sign in there and allow access; this sheet carries on by itself.</p>
        <p class="cd-help"><a target="_blank" rel="noopener noreferrer" href="${esc(f.authorizeUrl)}">Open the sign-in page again</a></p>
        <label class="cd-field">Ended up on a page that wouldn’t load? Paste its whole address here<input data-paste placeholder="http://127.0.0.1:…/api/clouddrives/callback?code=…" autocomplete="off" spellcheck="false"></label>
        <div class="cd-msg" role="status">Waiting for you to sign in…</div>`
      window.open(f.authorizeUrl, '_blank', 'noopener')
    }
    foot.innerHTML = `<button type="button" class="hw-btn" data-do="back">Cancel</button>${f.userCode ? '' : '<button type="button" class="hw-btn solid" data-do="paste">Finish</button>'}`
    const msg = body.querySelector('.cd-msg')
    foot.onclick = async e => {
      const what = e.target.closest('[data-do]')?.dataset.do
      if (what === 'back') return home()
      if (what !== 'paste') return
      try { const r = await api('/api/clouddrives/finish', { flow: f.id, url: body.querySelector('[data-paste]').value.trim() }); if (r.state === 'done') finished(r) } catch (err) { msg.className = 'cd-msg bad'; msg.textContent = err.message }
    }
    const poll = async () => {
      if (!sheet) return
      try {
        const r = await api(`/api/clouddrives/flow?id=${encodeURIComponent(f.id)}`)
        if (r.state === 'done') return finished(r)
        if (r.state === 'failed') { msg.className = 'cd-msg bad'; msg.textContent = r.message || 'The sign-in didn’t work'; return }
      } catch (err) { msg.className = 'cd-msg bad'; msg.textContent = err.message; return }
      timer = setTimeout(poll, 2000)
    }
    timer = setTimeout(poll, 2000)
  }

  function finished(r) {
    stop()
    hud(r.message || 'Connected')
    refreshFiles()
    reload().then(() => { const m = sheet?.body.querySelector('.cd-msg'); if (m) { m.className = `cd-msg ${r.warn ? 'bad' : 'good'}`; m.textContent = r.warn || `${r.message}. It’s on the Files tab under Cloud.` } })
  }

  window.HUB_CLOUD = { open }
})()
