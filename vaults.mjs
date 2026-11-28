// Password vaults: 1Password and Bitwarden, through their own official tools, so the hub can put one of your
// saved keys into a connection without you copying it by hand. Each manager is a provider in PROVIDERS below;
// adding KeePass or Proton Pass is one more entry with the same five calls.
//   GET  /api/vaults                         each manager: added, signed in, reachable. Never a value.
//   POST /api/vaults/<id>/add  { settings }  adds it (1Password: a command path; Bitwarden: the `bw serve` address)
//   POST /api/vaults/<id>/token { token }    1Password only: a service-account token, kept in secrets.json
//   POST /api/vaults/<id>/check              checks it again (1Password may ask you to approve in its own app)
//   POST /api/vaults/<id>/remove             forgets it here. Nothing in the vault changes.
//   GET  /api/vaults/<id>/vaults             vault names
//   GET  /api/vaults/<id>/items?vault=       item names
//   GET  /api/vaults/<id>/fields?vault=&item=   field names. Never a value.
//   POST /api/vaults/permission { agentNames: true|false }  whether the assistant may see the names
//   GET  /api/vaults/agent                   what the assistant sees: managers, and names when allowed
//   GET  /api/vaults/agent/items?provider=&vault=   item and field names for the assistant
//   POST /api/vaults/use { ref, connection, field }  puts one value into a connection's key. Always waits for a card.
//   GET  /api/vaults/confirm/<id>, POST { allow }   that card
// Sign-in is always yours, at the manager's own prompt or app: the hub never asks for a master password.
// A value is read only when a card is allowed, goes straight to the connection's own save (which checks it with the
// service), and is never sent to the page, the assistant, a log or config/hub.json.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { configPath, secrets as hubSecrets, saveSecrets as hubSaveSecrets, scrubSecrets, PORT } from './config.mjs'

const ASK_LIFE = 10 * 60e3
const STATUS_LIFE = 30e3
const RUN_TIMEOUT = 20e3
const CHECK_TIMEOUT = 120e3 // 1Password's app may be waiting for you to approve
const MAX_OUT = 8_000_000
const MAX_ITEMS = 5000
const ID = /^[A-Za-z0-9][\w.-]{0,79}$/
const FIELD_ID = /^[A-Za-z0-9][\w.:\- ]{0,119}$/

const fail = (message, status = 400) => Object.assign(new Error(message), { status })
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const clean = (s, n = 120) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n)
const hideIn = (text, values) => {
  let t = String(text ?? '')
  for (const v of values) if (v && v.length >= 4) t = t.split(v).join('[hidden]')
  return scrubSecrets(t)
}

// Kinds of item the hub never reads from, whatever is asked: cards, bank details and identity papers.
const OP_REFUSED = new Set(['CREDIT_CARD', 'BANK_ACCOUNT', 'IDENTITY', 'PASSPORT', 'DRIVER_LICENSE', 'SOCIAL_SECURITY_NUMBER', 'MEMBERSHIP', 'OUTDOOR_LICENSE', 'REWARD_PROGRAM', 'MEDICAL_RECORD', 'CRYPTO_WALLET'])
const BW_KIND = { 1: 'login', 2: 'note', 3: 'card', 4: 'identity', 5: 'ssh-key' }
const BW_REFUSED = new Set([3, 4])

// A vault reference: vault:<provider>/<vault>/<item>/<field>, each part URI-encoded. It names a value, never holds one.
export function makeRef({ provider, vault, item, field }) {
  return `vault:${[provider, vault, item, field].map(x => encodeURIComponent(String(x))).join('/')}`
}
export function parseRef(ref) {
  const m = /^vault:([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(String(ref || ''))
  if (!m) throw fail('That isn’t a vault reference. It looks like vault:<manager>/<vault>/<item>/<field>')
  let parts
  try { parts = m.slice(1).map(decodeURIComponent) } catch { throw fail('That vault reference is garbled') }
  const [provider, vault, item, field] = parts
  if (!PROVIDERS[provider]) throw fail('There’s no password manager with that id')
  if (!ID.test(vault) || !ID.test(item) || !FIELD_ID.test(field)) throw fail('That vault reference has a part that isn’t an id')
  return { provider, vault, item, field }
}

// Runs one of the manager's own commands, with its arguments as a list so nothing is read by a shell.
export function runTool(command, args, { env, timeout = RUN_TIMEOUT } = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false
    let child
    const finish = r => { if (!done) { done = true; clearTimeout(timer); resolve(r) } }
    try {
      child = spawn(command, args, { env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) { return resolve({ code: -1, out: '', err: '', missing: e.code === 'ENOENT', error: e.message }) }
    const timer = setTimeout(() => { try { child.kill() } catch {} finish({ code: -1, out, err, timedOut: true }) }, timeout)
    child.stdout.on('data', d => { out += d; if (out.length > MAX_OUT) { try { child.kill() } catch {} } })
    child.stderr.on('data', d => { err = (err + d).slice(-8000) })
    child.on('error', e => finish({ code: -1, out: '', err, missing: e.code === 'ENOENT', error: e.message }))
    child.on('close', code => finish({ code, out, err }))
  })
}
const json = text => { try { return JSON.parse(text) } catch { return null } }

// ── 1Password, through `op` (https://developer.1password.com/docs/cli). Either its desktop app is set to
//    integrate with the CLI (you approve each new session in the app), or a service-account token is saved here.
const onePassword = {
  id: 'onepassword',
  name: '1Password',
  how: [
    'Install the 1Password CLI: winget install AgileBits.1Password.CLI (or see developer.1password.com/docs/cli/get-started).',
    'Either: in the 1Password app, Settings › Developer, turn on “Integrate with 1Password CLI”. Then press Check here and approve in 1Password.',
    'Or: make a service account at 1password.com (Developer › Service Accounts), give it only the vaults the hub may use, and paste its token in the hub’s own field. Never your master password.',
  ],
  settings: [{ name: 'command', label: 'Path to op', placeholder: 'op', optional: true }],
  tokenField: { name: 'serviceAccountToken', label: 'Service-account token (optional)' },
  env: ctx => (ctx.secret('serviceAccountToken') ? { OP_SERVICE_ACCOUNT_TOKEN: ctx.secret('serviceAccountToken') } : {}),
  async op(ctx, args, timeout) {
    const r = await ctx.run(ctx.settings.command || 'op', [...args, '--format', 'json'], { env: this.env(ctx), timeout })
    if (r.missing) throw fail('The 1Password CLI (op) isn’t installed, or isn’t where the hub looks', 424)
    if (r.timedOut) throw fail('1Password didn’t answer in time. If its app asked you to approve, approve it and press Check again', 504)
    if (r.code !== 0) {
      const why = clean(r.err, 300)
      if (/not (currently )?signed in|no accounts? configured|sign ?in|authoriz|session expired|locked/i.test(why)) throw fail(`1Password is locked or not signed in. ${why}`, 401)
      throw fail(`1Password said: ${why || `exit ${r.code}`}`, 502)
    }
    const v = json(r.out)
    if (v === null) throw fail('1Password’s answer wasn’t readable', 502)
    return v
  },
  async status(ctx) {
    try {
      const me = await this.op(ctx, ['whoami'])
      return { state: 'ready', account: clean(me?.email || me?.url || (ctx.secret('serviceAccountToken') ? 'Service account' : ''), 80), message: 'Signed in' }
    } catch (e) {
      if (e.status === 424) return { state: 'missing', message: e.message }
      if (e.status === 401) return { state: 'locked', message: 'Locked. Press Check, then approve in the 1Password app, or save a service-account token' }
      return { state: 'error', message: e.message }
    }
  },
  // A real read: with the app integration this is what makes 1Password ask you to approve.
  async check(ctx) {
    const list = await this.op(ctx, ['vault', 'list'], CHECK_TIMEOUT)
    return { state: 'ready', message: `Signed in. ${list.length} vault${list.length === 1 ? '' : 's'}` }
  },
  async vaults(ctx) {
    const list = await this.op(ctx, ['vault', 'list'])
    return (Array.isArray(list) ? list : []).filter(v => ID.test(v?.id || '')).map(v => ({ id: v.id, name: clean(v.name, 80) }))
  },
  async items(ctx, vault) {
    const list = await this.op(ctx, ['item', 'list', '--vault', vault])
    return (Array.isArray(list) ? list : []).filter(i => ID.test(i?.id || '')).slice(0, MAX_ITEMS).map(i => ({ id: i.id, name: clean(i.title, 120), kind: clean(i.category, 40).toLowerCase(), refused: OP_REFUSED.has(i.category) }))
  },
  // The item comes back whole from op; only the names leave this function.
  async rawItem(ctx, vault, item) {
    const it = await this.op(ctx, ['item', 'get', item, '--vault', vault, '--reveal'])
    if (!isObj(it)) throw fail('1Password’s answer wasn’t readable', 502)
    if (OP_REFUSED.has(it.category)) throw fail('The hub doesn’t read cards, bank details or identity documents', 403)
    return it
  },
  async fields(ctx, vault, item) {
    const it = await this.rawItem(ctx, vault, item)
    return (it.fields || []).filter(f => f && f.type !== 'OTP' && FIELD_ID.test(f.id || '') && typeof f.value === 'string' && f.value !== '')
      .map(f => ({ id: f.id, label: clean(f.label || f.id, 80), kind: f.type === 'CONCEALED' ? 'secret' : 'text', ...(f.section?.label ? { section: clean(f.section.label, 60) } : {}) }))
  },
  async read(ctx, vault, item, field) {
    const it = await this.rawItem(ctx, vault, item)
    const f = (it.fields || []).find(x => x?.id === field)
    if (!f || f.type === 'OTP' || typeof f.value !== 'string' || !f.value) throw fail('That field isn’t in the item, or is empty', 404)
    return f.value
  },
}

// ── Bitwarden, through the official CLI's own local server, `bw serve` (https://bitwarden.com/help/cli/#serve).
//    You unlock it yourself in a terminal, at bw's own prompt, and leave the server running for the hub to ask.
const isLoopbackUrl = u => { try { const x = new URL(u); return x.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(x.hostname) } catch { return false } }
const bitwarden = {
  id: 'bitwarden',
  name: 'Bitwarden',
  how: [
    'Install the Bitwarden CLI: winget install Bitwarden.CLI (or npm install -g @bitwarden/cli).',
    'In a terminal, sign in once yourself: bw login',
    'Each time you want the hub to reach it, unlock and start its local server in that terminal: $env:BW_SESSION = bw unlock --raw; bw serve --hostname 127.0.0.1 --port 8087',
    'bw asks for your master password at its own prompt. The hub never does. Close that terminal to lock it again.',
  ],
  settings: [
    { name: 'url', label: 'bw serve address', placeholder: 'http://127.0.0.1:8087', optional: true },
    { name: 'command', label: 'Path to bw', placeholder: 'bw', optional: true },
  ],
  base: ctx => (ctx.settings.url || 'http://127.0.0.1:8087').replace(/\/+$/, ''),
  async get(ctx, p) {
    const base = this.base(ctx)
    if (!isLoopbackUrl(base)) throw fail('The bw serve address has to be on this computer (http://127.0.0.1:port)')
    let r
    try { r = await ctx.fetch(`${base}${p}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(RUN_TIMEOUT) }) } catch { throw fail('bw serve isn’t running. Start it in a terminal (see How to set this up)', 503) }
    const body = json(await r.text())
    if (!r.ok || body?.success === false) {
      const why = clean(body?.message, 200)
      if (/locked|unlock/i.test(why)) throw fail('Bitwarden is locked. Unlock it in your terminal, then start bw serve again', 401)
      throw fail(`Bitwarden said: ${why || `HTTP ${r.status}`}`, 502)
    }
    return body?.data
  },
  async status(ctx) {
    try {
      const t = (await this.get(ctx, '/status'))?.template || {}
      if (t.status === 'unlocked') return { state: 'ready', account: clean(t.userEmail, 80), message: 'Unlocked' }
      if (t.status === 'locked') return { state: 'locked', account: clean(t.userEmail, 80), message: 'Locked. Unlock it in your terminal and start bw serve again' }
      return { state: 'signed-out', message: 'Not signed in. Run bw login in a terminal' }
    } catch (e) {
      if (e.status !== 503) return { state: 'error', message: e.message }
      // Not running: the CLI itself can still say whether it's installed and signed in. It reads no vault for this.
      const r = await ctx.run(ctx.settings.command || 'bw', ['status'], { timeout: RUN_TIMEOUT })
      if (r.missing) return { state: 'missing', message: 'The Bitwarden CLI (bw) isn’t installed, or isn’t where the hub looks' }
      const s = json(r.out)
      if (s?.status === 'unauthenticated') return { state: 'signed-out', message: 'Not signed in. Run bw login in a terminal' }
      return { state: 'not-running', message: 'Signed in, but bw serve isn’t running. Unlock and start it in a terminal' }
    }
  },
  async check(ctx) { return this.status(ctx) },
  async vaults(ctx) {
    const orgs = await this.get(ctx, '/list/object/organizations')
    return [{ id: 'personal', name: 'My vault' }, ...(orgs?.data || []).filter(o => ID.test(o?.id || '')).map(o => ({ id: o.id, name: clean(o.name, 80) }))]
  },
  async items(ctx, vault) {
    const all = (await this.get(ctx, '/list/object/items'))?.data || []
    // Every item comes back whole; it is cut to its name here, before anything else sees it.
    return all.filter(i => ID.test(i?.id || '') && (vault === 'personal' ? !i.organizationId : i.organizationId === vault)).slice(0, MAX_ITEMS)
      .map(i => ({ id: i.id, name: clean(i.name, 120), kind: BW_KIND[i.type] || 'other', refused: BW_REFUSED.has(i.type) }))
  },
  async rawItem(ctx, vault, item) {
    const it = await this.get(ctx, `/object/item/${encodeURIComponent(item)}`)
    if (!isObj(it) || (vault === 'personal' ? !!it.organizationId : it.organizationId !== vault)) throw fail('That item isn’t in that vault', 404)
    if (BW_REFUSED.has(it.type)) throw fail('The hub doesn’t read cards or identities', 403)
    return it
  },
  valuesOf(it) {
    const out = []
    if (typeof it.login?.username === 'string' && it.login.username) out.push({ id: 'username', label: 'Username', kind: 'text', value: it.login.username })
    if (typeof it.login?.password === 'string' && it.login.password) out.push({ id: 'password', label: 'Password', kind: 'secret', value: it.login.password })
    if (typeof it.notes === 'string' && it.notes) out.push({ id: 'notes', label: 'Notes', kind: 'secret', value: it.notes })
    for (const f of it.fields || []) {
      const id = `field:${f?.name}`
      if (f && typeof f.value === 'string' && f.value && FIELD_ID.test(id) && !out.some(x => x.id === id)) out.push({ id, label: clean(f.name, 80), kind: f.type === 1 ? 'secret' : 'text', value: f.value })
    }
    return out
  },
  async fields(ctx, vault, item) { return this.valuesOf(await this.rawItem(ctx, vault, item)).map(({ id, label, kind }) => ({ id, label, kind })) },
  async read(ctx, vault, item, field) {
    const f = this.valuesOf(await this.rawItem(ctx, vault, item)).find(x => x.id === field)
    if (!f) throw fail('That field isn’t in the item, or is empty', 404)
    return f.value
  },
}

export const PROVIDERS = { onepassword: onePassword, bitwarden }

// The hub's own connections, over loopback, so a value lands through exactly the same save (and its check) as a typed key.
const hubCall = async (p, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method: body ? 'POST' : 'GET', headers: { 'x-hub': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60e3) })
  return { status: r.status, body: await r.json().catch(() => ({})) }
}

export function create({ here, runCommand: run = runTool, fetchFn = fetch, call = hubCall, stateFile = configPath('vaults.json'), secrets = hubSecrets, saveSecrets = hubSaveSecrets } = {}) {
  const LOG = path.join(here || '.', 'data', 'vault-uses.log')
  const asks = new Map()
  const statusCache = new Map()

  // config/vaults.json: which managers are added and their non-secret settings. Never a value or a token.
  const readState = () => {
    const s = json((() => { try { return fs.readFileSync(stateFile, 'utf8') } catch { return '' } })()) || {}
    return { providers: isObj(s.providers) ? s.providers : {}, agentNames: s.agentNames !== false, links: Array.isArray(s.links) ? s.links.filter(isObj) : [] }
  }
  const writeState = st => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true })
    const tmp = `${stateFile}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2))
    fs.renameSync(tmp, stateFile)
  }
  const tokens = () => (isObj(secrets().vaults) ? secrets().vaults : {})
  const tokenName = (pid, name) => `${pid}${name[0].toUpperCase()}${name.slice(1)}` // onepasswordServiceAccountToken: a name the scrubber knows
  const ctxFor = pid => {
    const settings = readState().providers[pid]?.settings || {}
    return { settings, run, fetch: fetchFn, secret: name => { const v = tokens()[tokenName(pid, name)]; return typeof v === 'string' ? v : '' } }
  }
  const providerOf = id => { const p = PROVIDERS[id]; if (!p) throw fail('There’s no password manager with that id', 404); return p }
  const added = id => !!readState().providers[id]
  const mustBeAdded = id => { if (!added(id)) throw fail(`${providerOf(id).name} isn’t added yet. Add it under Settings › Password Vaults`, 409) }

  const logUse = (what, outcome) => {
    try {
      fs.mkdirSync(path.dirname(LOG), { recursive: true })
      fs.appendFileSync(LOG, `${new Date().toISOString()}\t${outcome}\t${clean(scrubSecrets(what), 300)}\n`)
    } catch {}
  }

  async function status(id, fresh) {
    const hit = statusCache.get(id)
    if (!fresh && hit && Date.now() - hit.at < STATUS_LIFE) return hit.value
    let value
    try { value = await providerOf(id).status(ctxFor(id)) } catch (e) { value = { state: 'error', message: e.message } }
    value = { state: value.state, message: scrubSecrets(clean(value.message, 300)), account: clean(value.account, 80) }
    statusCache.set(id, { at: Date.now(), value })
    return value
  }
  const view = async (id, fresh) => {
    const p = PROVIDERS[id], st = readState(), on = !!st.providers[id]
    return {
      id, name: p.name, added: on, how: p.how, settings: p.settings, values: on ? st.providers[id].settings || {} : {},
      token: p.tokenField ? { label: p.tokenField.label, saved: !!ctxFor(id).secret(p.tokenField.name) } : null,
      ...(on ? await status(id, fresh) : { state: 'off', message: 'Not added', account: '' }),
    }
  }
  const list = fresh => Promise.all(Object.keys(PROVIDERS).map(id => view(id, fresh)))

  const cleanSettings = (p, given) => {
    const out = {}
    for (const f of p.settings) {
      const v = clean(given?.[f.name], 400)
      if (!v) continue
      if (f.name === 'url' && !isLoopbackUrl(v)) throw fail('The bw serve address has to be on this computer, like http://127.0.0.1:8087')
      if (f.name === 'command' && (/[\r\n"|&;<>`$]/.test(v) || /^-/.test(v))) throw fail('That isn’t a program path')
      out[f.name] = v
    }
    return out
  }

  // The names of what's in one vault, for the page, and for the assistant when that's allowed.
  async function names(id, vault, item) {
    mustBeAdded(id)
    const p = providerOf(id), ctx = ctxFor(id)
    if (vault === undefined) return { vaults: await p.vaults(ctx) }
    if (!ID.test(String(vault))) throw fail('vault has to be an id from the vault list')
    if (item === undefined) return { items: await p.items(ctx, vault) }
    if (!ID.test(String(item))) throw fail('item has to be an id from the item list')
    return { fields: await p.fields(ctx, vault, item) }
  }

  // What a card says, in names: “OpenAI key” (credential) from 1Password, vault Private.
  async function describe(r) {
    const p = providerOf(r.provider), ctx = ctxFor(r.provider)
    const vault = (await p.vaults(ctx)).find(v => v.id === r.vault)
    if (!vault) throw fail('That vault isn’t there any more', 404)
    const item = (await p.items(ctx, r.vault)).find(i => i.id === r.item)
    if (!item) throw fail('That item isn’t in that vault', 404)
    if (item.refused) throw fail('The hub doesn’t read cards, bank details or identity documents', 403)
    const field = (await p.fields(ctx, r.vault, r.item)).find(f => f.id === r.field)
    if (!field) throw fail('That field isn’t in the item, or is empty', 404)
    return { provider: p.name, vault: vault.name, item: item.name, field: field.label }
  }

  async function target(connection, field) {
    const id = clean(connection, 48)
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) throw fail('connection has to be an id from connections_list')
    const { status: s, body } = await call('/api/connections')
    if (s !== 200) throw fail('Couldn’t read the hub’s connections', 502)
    const c = (body.connections || []).find(x => x.id === id)
    if (!c) throw fail('There’s no connection with that id', 404)
    const fields = (c.fields || []).filter(f => f && typeof f.name === 'string')
    const f = field ? fields.find(x => x.name === field) : fields.find(x => x.secret)
    if (!f) throw fail(field ? `${c.name} has no field called ${clean(field, 40)}. Its fields: ${fields.map(x => x.name).join(', ') || 'none'}` : `${c.name} has no key field to fill`)
    return { id: c.id, name: c.name, field: f.name, fieldLabel: clean(f.label || f.name, 60) }
  }

  async function use(body, via) {
    const r = parseRef(body?.ref)
    mustBeAdded(r.provider)
    const [names, to] = await Promise.all([describe(r), target(body?.connection, body?.field ? clean(body.field, 60) : '')])
    const what = `Put “${names.item}” (${names.field}) from ${names.provider} into ${to.name}’s ${to.fieldLabel}?`
    const label = `${names.provider} › ${names.vault} › ${names.item} › ${names.field}  →  ${to.name} (${to.fieldLabel}). The value goes straight to ${to.name}’s own check and is never shown.`
    const id = crypto.randomBytes(16).toString('hex')
    for (const [k, a] of asks) if (a.expires < Date.now()) asks.delete(k)
    const line = `${names.provider}/${names.vault}/${names.item}/${names.field} -> ${to.id}.${to.field} (${via})`
    asks.set(id, {
      what, label, expires: Date.now() + ASK_LIFE,
      denied: () => logUse(line, 'denied'),
      step: async () => {
        // Checked again: the vault may have locked, or the item moved, since the card went up.
        const again = await describe(r)
        const value = await providerOf(r.provider).read(ctxFor(r.provider), r.vault, r.item, r.field)
        let out
        try {
          out = await call(`/api/connections/${to.id}/save`, { fields: { [to.field]: value } })
        } catch (e) { throw fail(hideIn(e.message, [value]), 502) }
        const ok = out.status === 200 && out.body?.ok !== false
        const message = hideIn(clean(out.body?.message || out.body?.error || '', 300), [value])
        logUse(line, ok ? 'saved' : 'refused')
        if (ok) {
          const st = readState()
          const ref = makeRef(r)
          st.links = [...st.links.filter(l => !(l.connection === to.id && l.field === to.field)), { ref, connection: to.id, field: to.field, label: `${again.provider} › ${again.vault} › ${again.item} › ${again.field}`, at: Date.now() }].slice(-200)
          writeState(st)
        }
        return { ok, message: ok ? `${to.name} now uses “${again.item}” from ${again.provider}. ${message}`.trim() : `${to.name} didn’t take it: ${message || 'the service refused it'}` }
      },
    })
    return { ask: { id, what, error: `${what} A card is on screen. Stop here and wait for the user. Only the card’s Allow counts, and a typed yes doesn’t.` } }
  }

  // The assistant's view: which managers are here and ready, and names when the owner allows them. Never a value.
  async function agentView() {
    const st = readState()
    const out = []
    for (const id of Object.keys(PROVIDERS)) {
      if (!st.providers[id]) { out.push({ id, name: PROVIDERS[id].name, added: false }); continue }
      const s = await status(id)
      const entry = { id, name: PROVIDERS[id].name, added: true, state: s.state }
      if (s.state === 'ready' && st.agentNames) { try { entry.vaults = await PROVIDERS[id].vaults(ctxFor(id)) } catch (e) { entry.error = scrubSecrets(e.message) } }
      out.push(entry)
    }
    return {
      managers: out, namesAllowed: st.agentNames,
      linked: st.links.map(l => ({ connection: l.connection, field: l.field, from: l.label })),
      note: 'You never see a value. To put one into a connection, call vault_use with a ref from vault_items; the user answers a card.',
    }
  }

  return async function route(url, req, res, { send: reply, readBody }) {
    const p = url.pathname
    if (p !== '/api/vaults' && !p.startsWith('/api/vaults/')) return false
    const out = (body, status = 200) => (reply(res, status, body), true)
    const guarded = async fn => {
      try { return out(await fn()) } catch (e) { return out({ ok: false, error: scrubSecrets(e.message) }, e.status === 400 ? 200 : e.status || 500) }
    }
    if (p === '/api/vaults' && req.method === 'GET') return guarded(async () => { const st = readState(); return { managers: await list(url.searchParams.get('fresh') === '1'), agentNames: st.agentNames, links: st.links } })
    if (p === '/api/vaults/agent' && req.method === 'GET') return guarded(agentView)
    if (p === '/api/vaults/agent/items' && req.method === 'GET') {
      return guarded(async () => {
        if (!readState().agentNames) throw fail('The owner has turned off the assistant seeing vault names', 403)
        const id = clean(url.searchParams.get('provider'), 40), vault = url.searchParams.get('vault')
        if (!vault) return names(id)
        const { items } = await names(id, vault)
        const item = url.searchParams.get('item')
        if (!item) return { items: items.filter(i => !i.refused).map(({ id: iid, name, kind }) => ({ id: iid, name, kind })) }
        const { fields } = await names(id, vault, item)
        return { fields: fields.map(f => ({ ...f, ref: makeRef({ provider: id, vault, item, field: f.id }) })) }
      })
    }
    const conf = /^\/api\/vaults\/confirm\/([0-9a-f]{32})$/.exec(p)
    if (conf) {
      const a = asks.get(conf[1])
      if (!a || a.expires < Date.now()) return out({ error: 'That ask has run out.' }, 404)
      if (req.method === 'GET') return out({ what: a.what, label: a.label })
      if (req.method !== 'POST') return out({ error: 'method not allowed' }, 405)
      const { allow } = await readBody(req)
      asks.delete(conf[1]) // one answer, so a yes can't be used twice
      if (allow !== true) { a.denied(); return out({ ok: true, allowed: false }) }
      try { return out({ allowed: true, ...await a.step() }) } catch (e) { logUse(a.label, 'failed'); return out({ ok: false, allowed: true, message: scrubSecrets(e.message) }) }
    }
    const m = /^\/api\/vaults\/([a-z0-9]+)\/(vaults|items|fields)$/.exec(p)
    if (m && req.method === 'GET') {
      return guarded(async () => {
        const vault = m[2] === 'vaults' ? undefined : url.searchParams.get('vault') || ''
        const item = m[2] === 'fields' ? url.searchParams.get('item') || '' : undefined
        return names(m[1], vault, item)
      })
    }
    if (req.method !== 'POST') return out({ error: 'method not allowed' }, 405)
    if (p === '/api/vaults/use') {
      try {
        const done = await use(await readBody(req), 'card')
        return out({ error: done.ask.error, needsConfirmation: true, id: done.ask.id, what: done.ask.what }, 428)
      } catch (e) { return out({ ok: false, error: scrubSecrets(e.message) }, e.status || 500) }
    }
    if (p === '/api/vaults/permission') {
      return guarded(async () => {
        const b = await readBody(req)
        if (typeof b?.agentNames !== 'boolean') throw fail('agentNames has to be true or false')
        const st = readState(); st.agentNames = b.agentNames; writeState(st)
        return { ok: true, agentNames: st.agentNames }
      })
    }
    const act = /^\/api\/vaults\/([a-z0-9]+)\/(add|token|check|remove)$/.exec(p)
    if (!act) return out({ error: 'not found' }, 404)
    return guarded(async () => {
      const id = act[1], pv = providerOf(id), body = await readBody(req)
      if (act[2] === 'add') {
        const st = readState()
        st.providers[id] = { settings: cleanSettings(pv, body?.settings), at: Date.now() }
        writeState(st)
        return { ok: true, manager: await view(id, true) }
      }
      if (act[2] === 'remove') {
        const st = readState()
        delete st.providers[id]
        st.links = st.links.filter(l => { try { return parseRef(l.ref).provider !== id } catch { return false } })
        writeState(st)
        if (pv.tokenField && tokenName(id, pv.tokenField.name) in tokens()) { const t = { ...tokens() }; delete t[tokenName(id, pv.tokenField.name)]; saveSecrets({ vaults: t }) }
        statusCache.delete(id)
        return { ok: true, manager: await view(id) }
      }
      if (act[2] === 'token') {
        if (!pv.tokenField) throw fail(`${pv.name} doesn’t take a token here`)
        mustBeAdded(id)
        const token = typeof body?.token === 'string' ? body.token.trim() : ''
        if (token && (token.length < 20 || token.length > 4000 || /\s/.test(token))) throw fail('That doesn’t look like a service-account token')
        const t = { ...tokens() }
        if (token) t[tokenName(id, pv.tokenField.name)] = token; else delete t[tokenName(id, pv.tokenField.name)]
        saveSecrets({ vaults: t })
        return { ok: true, manager: await view(id, true) }
      }
      // check
      mustBeAdded(id)
      let s
      try { s = await pv.check(ctxFor(id)) } catch (e) { s = { state: e.status === 401 ? 'locked' : e.status === 424 ? 'missing' : 'error', message: e.message } }
      // What the real read found stands for a while, since with the app integration `whoami` can lag behind it.
      const prev = statusCache.get(id)?.value
      statusCache.set(id, { at: Date.now(), value: { state: s.state, message: scrubSecrets(clean(s.message, 300)), account: clean(s.account || prev?.account, 80) } })
      const v = await view(id)
      return { ok: v.state === 'ready', message: s.state === 'ready' ? s.message : v.message, manager: v }
    })
  }
}
