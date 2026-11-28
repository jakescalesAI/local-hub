// Password Vaults: 1Password and Bitwarden, connected through their own official tools (vaults.mjs).
// window.HUB_VAULTS() opens this page (Settings › Connections). It shows names only: no value ever reaches the page.
// Using a saved key for a connection goes through the same Allow card the assistant's ask does.
;(() => {
  const S = { managers: null, links: [], agentNames: true, at: 0, error: '' }
  const STATE = { ready: 'Ready', locked: 'Locked', 'signed-out': 'Not signed in', 'not-running': 'Not running', missing: 'Not installed', error: 'Problem', off: 'Not added' }

  const css = document.createElement('style')
  css.textContent = `
.pv-state { flex: none; color: var(--label-2); font-size: 13px; letter-spacing: -0.006em; }
.pv-state.on { color: var(--green); }
.pv-state.warn { color: color-mix(in srgb, var(--orange) 78%, var(--label)); }
.pv-path { color: var(--label-2); font-size: 13px; margin: 0 0 10px; overflow-wrap: anywhere; }
.pv-path button { border: 0; background: none; color: var(--blue); font: inherit; padding: 0; cursor: pointer; }
.pv-code { font: 13px ui-monospace, SFMono-Regular, Consolas, monospace; user-select: all; overflow-wrap: anywhere; }
`
  document.head.append(css)

  const get = p => api(`/api/vaults${p}`)
  const post = async (p, body) => {
    const r = await api(`/api/vaults${p}`, body || {})
    if (r.ok === false && r.error) throw new Error(r.error)
    return r
  }
  const load = async force => {
    if (S.managers && !force && Date.now() - S.at < 15e3) return
    try {
      const r = await get('')
      Object.assign(S, { managers: r.managers, links: r.links || [], agentNames: r.agentNames !== false, at: Date.now(), error: '' })
    } catch (e) { S.error = e.message }
    if (typeof env !== 'undefined' && env === 'vaults') render()
  }
  const byId = id => S.managers?.find(m => m.id === id)
  const stateClass = m => (m.state === 'ready' ? 'on' : m.added ? 'warn' : '')
  const stateText = m => (m.state === 'ready' && m.account ? `Ready · ${m.account}` : STATE[m.state] || m.state)

  const row = m => `<div class="row"><button class="row-line tap" data-pv="${esc(m.id)}"><span class="txt"><div class="t1">${esc(m.name)}</div><div class="t2">${esc(m.added ? m.message : 'Not added')}</div></span><span class="pv-state ${stateClass(m)}">${esc(stateText(m))}</span></button></div>`
  const linkRow = l => `<div class="row"><div class="row-line"><span class="txt"><div class="t1">${esc(l.connection)} · ${esc(l.field)}</div><div class="t2">${esc(l.label)}</div></span><button class="cn-rowbtn" data-pv-relink="${esc(l.ref)}" data-conn="${esc(l.connection)}" data-field="${esc(l.field)}">Refresh</button></div></div>`

  const renderPage = () => {
    if (S.error && !S.managers) return `<div class="notice">Couldn’t load password vaults: ${esc(S.error)}</div>`
    if (!S.managers) return '<div class="notice">Loading…</div>'
    return `<div class="cn-page">${[
      group('pv-managers', 'Password Managers', 'Sign-in happens in each manager’s own app or terminal. The hub never asks for a master password, and no saved value is ever shown here.', S.managers.map(row)),
      group('pv-links', 'Connections Using a Vault', 'Refresh puts the vault’s current value into the connection again, after you allow it.', S.links.map(linkRow)),
      group('pv-agent', 'Assistant', '', [`<div class="row"><label class="row-line"><span class="txt"><div class="t1">Let the assistant see names</div><div class="t2">Vault, item and field names, so it can suggest one. Never a value, and every use waits for your Allow.</div></span><input type="checkbox" data-pv-agent ${S.agentNames ? 'checked' : ''}></label></div>`]),
    ].join('')}</div>`
  }

  document.addEventListener('click', e => {
    const t = (e.composedPath?.()[0] || e.target).closest?.('[data-pv], [data-pv-relink]')
    if (!t) return
    e.preventDefault()
    if (t.dataset.pv) openManager(t.dataset.pv)
    else useRef(t.dataset.pvRelink, t.dataset.conn, t.dataset.field).then(() => load(true))
  })
  document.addEventListener('change', async e => {
    const t = e.composedPath?.()[0] || e.target
    if (!t?.matches?.('[data-pv-agent]')) return
    try { await post('/permission', { agentNames: t.checked }); S.agentNames = t.checked } catch (err) { hud(err.message); t.checked = !t.checked }
  })

  const msg = (body, kind, text) => { const m = body.querySelector('.cn-msg-slot'); if (m) m.innerHTML = text ? `<div class="cn-msg ${kind}" role="status">${esc(text)}</div>` : '' }
  const howHtml = m => `<details class="cn-steps"${m.added && m.state === 'ready' ? '' : ' open'}><summary>How to set this up</summary><ol>${m.how.map(s => `<li>${esc(s).replace(/(winget install [\w.]+|npm install -g [@\w/.-]+|bw login|\$env:BW_SESSION = bw unlock --raw; bw serve [^<]*)/g, '<span class="pv-code">$1</span>')}</li>`).join('')}</ol></details>`
  const input = (f, v, i) => `<label class="cn-field"><span>${esc(f.label)}${f.optional ? ' (optional)' : ''}</span><input data-f="${esc(f.name)}" name="pv-${i}-${Math.random().toString(36).slice(2, 8)}" value="${esc(v || '')}" placeholder="${esc(f.placeholder || '')}" autocomplete="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore data-bwignore></label>`

  async function openManager(id) {
    if (!byId(id)) await load(true)
    const m = byId(id)
    if (!m) return hud('That manager isn’t in the list')
    const sheet = window.HUB_SHEET({ title: m.name, onClose: () => { if (env === 'vaults') load(true) } })
    paintManager(sheet, m)
  }

  function paintManager(sheet, m) {
    const { body, foot } = sheet
    const parts = [howHtml(m), '<div class="cn-msg-slot"></div>']
    if (m.added) parts.splice(0, 0, `<div class="cn-msg ${m.state === 'ready' ? 'good' : 'warn'}" role="status">${esc(stateText(m))}. ${esc(m.message)}</div>`)
    parts.push(`<div class="cn-form">${m.settings.map((f, i) => input(f, m.values?.[f.name], i)).join('')}</div>`)
    if (m.added && m.token) parts.push(`<div class="cn-form"><label class="cn-field"><span>${esc(m.token.label)}${m.token.saved ? ' · one is saved' : ''}</span><input data-token type="password" name="pv-t-${Math.random().toString(36).slice(2, 8)}" placeholder="${m.token.saved ? 'Leave empty to keep it' : 'ops_…'}" autocomplete="new-password" spellcheck="false" data-lpignore="true" data-1p-ignore data-bwignore></label></div>`)
    if (m.state === 'ready') parts.push('<section class="hw-dsec"><h3>Vaults</h3><div class="hw-dlist" data-pv-vaults><div class="hw-row"><span class="t">Loading…</span></div></div></section>')
    body.innerHTML = parts.join('')
    foot.innerHTML = m.added
      ? `<button type="button" class="hw-btn solid" data-do="save">Save</button><button type="button" class="hw-btn" data-do="check">Check</button><button type="button" class="hw-btn red" data-do="remove">Remove</button>`
      : '<button type="button" class="hw-btn solid" data-do="save">Add</button>'
    if (m.state === 'ready') browse(sheet, m)

    foot.onclick = async e => {
      const b = e.target.closest('[data-do]')
      if (!b) return
      b.disabled = true
      try {
        const settings = Object.fromEntries([...body.querySelectorAll('[data-f]')].map(i => [i.dataset.f, i.value.trim()]))
        if (b.dataset.do === 'save') {
          let r = await post(`/${m.id}/add`, { settings })
          const tok = body.querySelector('[data-token]')?.value.trim()
          if (tok) r = await post(`/${m.id}/token`, { token: tok })
          Object.assign(m, r.manager)
        } else if (b.dataset.do === 'check') {
          msg(body, 'warn', m.id === 'onepassword' ? 'Checking. If 1Password asks you to approve, approve it there.' : 'Checking…')
          const r = await api(`/api/vaults/${m.id}/check`, {})
          Object.assign(m, r.manager)
        } else if (b.dataset.do === 'remove') {
          if (!await alertBox({ title: `Remove ${m.name}?`, message: 'The hub forgets it. Nothing in your vault changes, and keys already in connections stay.', ok: 'Remove', danger: true })) return
          Object.assign(m, (await post(`/${m.id}/remove`)).manager)
        }
        paintManager(sheet, m)
      } catch (err) { msg(body, 'bad', err.message) } finally { b.disabled = false }
    }
  }

  // Vaults, then an item's names, then its field names. Each step asks the hub again; nothing is kept on the page.
  async function browse(sheet, m, vault, item) {
    const box = sheet.body.querySelector('[data-pv-vaults]')
    if (!box) return
    const head = box.closest('.hw-dsec').querySelector('h3')
    try {
      if (!vault) {
        head.textContent = 'Vaults'
        const { vaults } = await get(`/${m.id}/vaults`)
        box.innerHTML = vaults.length ? vaults.map(v => `<button type="button" class="hw-row tap" data-v="${esc(v.id)}"><span class="t ell">${esc(v.name)}</span></button>`).join('') : '<div class="hw-row"><span class="t">No vaults this sign-in can see</span></div>'
        box.onclick = e => { const v = e.target.closest('[data-v]'); if (v) browse(sheet, m, { id: v.dataset.v, name: v.textContent }) }
      } else if (!item) {
        head.innerHTML = `<span class="pv-path"><button data-back>Vaults</button> › ${esc(vault.name)}</span>`
        const { items } = await get(`/${m.id}/items?vault=${encodeURIComponent(vault.id)}`)
        box.innerHTML = items.length ? items.map(i => `<button type="button" class="hw-row tap" data-i="${esc(i.id)}" ${i.refused ? 'disabled title="The hub doesn’t read cards, bank details or identity documents"' : ''}><span class="t ell">${esc(i.name)}</span><span class="pv-state">${esc(i.kind)}</span></button>`).join('') : '<div class="hw-row"><span class="t">This vault is empty</span></div>'
        box.onclick = e => { const i = e.target.closest('[data-i]'); if (i && !i.disabled) browse(sheet, m, vault, { id: i.dataset.i, name: i.querySelector('.t').textContent }) }
        head.querySelector('[data-back]').onclick = () => browse(sheet, m)
      } else {
        head.innerHTML = `<span class="pv-path"><button data-back>Vaults</button> › <button data-up>${esc(vault.name)}</button> › ${esc(item.name)}</span>`
        const { fields } = await get(`/${m.id}/fields?vault=${encodeURIComponent(vault.id)}&item=${encodeURIComponent(item.id)}`)
        box.innerHTML = fields.length ? fields.map(f => `<div class="hw-row"><span class="t ell">${esc(f.section ? `${f.section} · ${f.label}` : f.label)}</span><button type="button" class="cn-rowbtn" data-use="${esc(f.id)}">Use for…</button></div>`).join('') : '<div class="hw-row"><span class="t">No fields the hub can use</span></div>'
        box.onclick = e => { const u = e.target.closest('[data-use]'); if (u) pickConnection(sheet, `vault:${[m.id, vault.id, item.id, u.dataset.use].map(encodeURIComponent).join('/')}`) }
        head.querySelector('[data-back]').onclick = () => browse(sheet, m)
        head.querySelector('[data-up]').onclick = () => browse(sheet, m, vault)
      }
    } catch (err) { box.innerHTML = `<div class="hw-row"><span class="t">${esc(err.message)}</span></div>` }
  }

  // Which connection gets the value. Then the hub shows what will happen and waits for Allow.
  async function pickConnection(sheet, ref) {
    let list = []
    try { list = (await api('/api/connections')).connections.filter(c => (c.fields || []).some(f => f.secret)) } catch (err) { return msg(sheet.body, 'bad', err.message) }
    const pick = window.HUB_SHEET({ title: 'Use for a Connection' })
    pick.body.innerHTML = `<div class="cn-msg-slot"></div><div class="cn-form"><label class="cn-field"><span>Connection</span><select data-c>${list.map(c => `<option value="${esc(c.id)}">${esc(c.name)}${c.connected ? ' (connected)' : ''}</option>`).join('')}</select></label><label class="cn-field"><span>Field</span><select data-fl></select></label></div>`
    const cSel = pick.body.querySelector('[data-c]'), fSel = pick.body.querySelector('[data-fl]')
    const fill = () => { const c = list.find(x => x.id === cSel.value); fSel.innerHTML = (c?.fields || []).map(f => `<option value="${esc(f.name)}">${esc(f.label)}</option>`).join(''); const s = c?.fields.find(f => f.secret); if (s) fSel.value = s.name }
    cSel.onchange = fill
    fill()
    pick.foot.innerHTML = '<button type="button" class="hw-btn solid" data-go>Continue</button>'
    pick.foot.onclick = async e => {
      if (!e.target.closest('[data-go]')) return
      const ok = await useRef(ref, cSel.value, fSel.value, pick.body)
      if (ok) { pick.close(); load(true) }
    }
  }

  async function useRef(ref, connection, field, body) {
    const say = (kind, text) => (body ? msg(body, kind, text) : hud(text))
    try {
      const r = await hubFetch('/api/vaults/use', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub': '1' }, body: JSON.stringify({ ref, connection, field }) })
      const out = await r.json().catch(() => ({}))
      if (r.status !== 428 || !out.id) return say('bad', out.error || `HTTP ${r.status}`), false
      const card = await api(`/api/vaults/confirm/${out.id}`)
      const allow = await alertBox({ title: card.what, message: card.label, ok: 'Allow' })
      const done = await api(`/api/vaults/confirm/${out.id}`, { allow: allow === true })
      if (!done.allowed) return say('warn', 'Nothing was changed'), false
      say(done.ok === false ? 'bad' : 'good', done.message)
      if (done.ok !== false) document.dispatchEvent(new Event('hub-connection'))
      return done.ok !== false
    } catch (err) { say('bad', err.message); return false }
  }

  window.HUB_VAULTS = () => setEnv('vaults')
  ;(window.TABS ||= {}).vaults = {
    title: 'Password Vaults',
    render: renderPage,
    load,
    ago: () => (S.at ? ago(S.at) : ''),
  }
})()
