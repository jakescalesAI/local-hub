// Cloud drives on the Files tab: the ones this computer already has as folders (OneDrive, Dropbox, Google Drive
// for desktop, Box, iCloud for Windows), and the ones the hub signs in to itself (Google Drive, OneDrive, Dropbox, WebDAV).
// Each one shows next to the local drives under its own name. files.mjs routes a page path such as "@dropbox/Photos"
// to the provider here, which speaks the same list/mkdir/rename/move/delete/text/write/raw/upload language as a local folder.
//
// Sign-ins use the owner's own app (a Google client, an Entra app, a Dropbox app): nothing of ours is in the repo.
// Tokens and passwords live in config/secrets.json under cloudDrives, under names the hub's scrubber knows
// (accessToken, refreshToken, clientSecret, password), and never reach the page, a log or an error message.
// Deletes go to the service's own bin: Google Drive's trash, OneDrive's recycle bin, Dropbox's deleted files.
// WebDAV has no bin, so the hub won't delete there.
//   GET  /api/clouddrives                   what's found on this computer, what's connected, what can be added
//   POST /api/clouddrives/add               { provider, fields } a WebDAV login, or the start of a sign-in
//   GET  /api/clouddrives/flow?id=          how a sign-in is going
//   POST /api/clouddrives/finish            { flow, url } the address the browser landed on, when it can't reach this computer
//   GET  /api/clouddrives/callback          where the service's sign-in page comes back to
//   POST /api/clouddrives/remove            { id } signs out (and tells the service to drop the token)
//   POST /api/clouddrives/rename            { id, label }
//   POST /api/clouddrives/show              { id, shown } shows or hides a drive found on this computer
import fs from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { hubConfig, saveHubConfig, secrets, saveSecrets, scrubSecrets, PORT, addonOn } from './config.mjs'
import { ICLOUD } from './platform.mjs'

const T = 20_000
export const UPLOAD_LIMIT = 150 * 2 ** 20 // the most one upload to a signed-in drive may be (Dropbox's own single-call limit)
const TEXT_LIMIT = 1 << 20
const RESULTS = 200
const FLOW_LIFE = 15 * 60e3
const QUOTA_AGE = 5 * 60e3

const fail = (message, code = 400) => Object.assign(new Error(scrubSecrets(message)), { code })
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const clean = (s, n = 200) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n)

/* ---------- what can be added ---------- */

export const PROVIDERS = {
  gdrive: {
    name: 'Google Drive', sign: 'oauth', bin: 'Google Drive’s trash',
    fields: [
      { name: 'client_id', label: 'OAuth client ID (Desktop app)', placeholder: '123456789-abc.apps.googleusercontent.com' },
      { name: 'client_secret', label: 'OAuth client secret', secret: true, placeholder: 'GOCSPX-…' },
    ],
    steps: [
      'Create a project at https://console.cloud.google.com/projectcreate',
      'Turn on the Google Drive API: https://console.cloud.google.com/apis/enableflow;apiid=drive.googleapis.com',
      'Under Branding and Audience, pick External and add your own Google address as a test user: https://console.developers.google.com/auth/audience',
      'Under Data Access, add the scope …/auth/drive: https://console.developers.google.com/auth/scopes',
      'Under Clients, create a client of type Desktop app and copy its ID and secret here: https://console.developers.google.com/auth/clients',
    ],
    note: 'While the Google project is in Testing, Google signs the hub out after 7 days. Publish the app (no review is needed for your own use) to stay signed in.',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    scopes: ['https://www.googleapis.com/auth/drive'],
    extra: { access_type: 'offline', prompt: 'consent' },
  },
  onedrive: {
    name: 'OneDrive', sign: 'device', bin: 'OneDrive’s recycle bin',
    fields: [
      { name: 'client_id', label: 'Application (client) ID', placeholder: '00000000-0000-0000-0000-000000000000' },
      { name: 'tenant', label: 'Accounts: consumers (personal), organizations, or common', placeholder: 'consumers', optional: true, default: 'consumers' },
    ],
    steps: [
      'Open https://entra.microsoft.com and go to App registrations, New registration',
      'Under Supported account types, pick one that includes personal Microsoft accounts',
      'Under Authentication, turn on Allow public client flows. No secret is needed',
      'Under API permissions, add Microsoft Graph delegated permissions Files.ReadWrite and User.Read',
      'Copy the Application (client) ID here',
    ],
    deviceUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/devicecode',
    tokenUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
    scopes: ['Files.ReadWrite', 'User.Read', 'offline_access'],
  },
  dropbox: {
    name: 'Dropbox', sign: 'oauth', bin: 'Dropbox’s deleted files',
    fields: [{ name: 'client_id', label: 'App key', placeholder: 'abc123xyz' }],
    steps: [
      'Open https://www.dropbox.com/developers/apps and Create app: Scoped access, Full Dropbox',
      'Under Permissions, tick files.metadata.read, files.content.read and files.content.write, then Submit',
      'Under Settings, add the redirect URI shown below',
      'Copy the App key here. The hub uses PKCE, so the app secret isn’t needed',
    ],
    authorizeUrl: 'https://www.dropbox.com/oauth2/authorize',
    tokenUrl: 'https://api.dropboxapi.com/oauth2/token',
    extra: { token_access_type: 'offline' },
  },
  webdav: {
    name: 'WebDAV', sign: 'basic', bin: '',
    fields: [
      { name: 'url', label: 'Address', placeholder: 'https://cloud.example.com/remote.php/dav/files/you/' },
      { name: 'user', label: 'User name' },
      { name: 'password', label: 'Password or app password', secret: true },
      { name: 'label', label: 'Name in Files', placeholder: 'Nextcloud', optional: true },
    ],
    steps: ['Nextcloud and ownCloud: Settings, Security, create an app password; the address is under Files settings, WebDAV', 'Synology, QNAP and most NAS boxes have a WebDAV server you can turn on'],
    note: 'WebDAV has no bin, so the hub won’t delete there.',
  },
}

// Services' addresses, kept here so the tests can point them at a fake.
export const BASES = { google: 'https://www.googleapis.com', graph: 'https://graph.microsoft.com/v1.0', dbxApi: 'https://api.dropboxapi.com/2', dbxContent: 'https://content.dropboxapi.com/2' }

/* ---------- where things are kept ---------- */

// secrets.json cloudDrives holds every signed-in drive; hub.json cloudDrives.hidden the found drives you hid.
let store = {
  accounts: () => (isObj(secrets().cloudDrives) ? secrets().cloudDrives : {}),
  saveAccounts: v => saveSecrets({ cloudDrives: v }),
  hidden: () => (Array.isArray(hubConfig().cloudDrives?.hidden) ? hubConfig().cloudDrives.hidden : []),
  saveHidden: v => saveHubConfig({ cloudDrives: { ...(isObj(hubConfig().cloudDrives) ? hubConfig().cloudDrives : {}), hidden: v } }),
}
export function useStore(s) { store = { ...store, ...s }; providers.clear(); quotas.clear() }

const accounts = () => Object.entries(store.accounts()).filter(([id, a]) => /^[a-z][a-z0-9-]{0,30}$/.test(id) && isObj(a) && PROVIDERS[a.provider])
const account = id => { const a = store.accounts()[id]; return isObj(a) && PROVIDERS[a.provider] ? a : null }
function saveAccount(id, a) { store.saveAccounts({ ...store.accounts(), [id]: a }); changed() }
function dropAccount(id) { const all = { ...store.accounts() }; delete all[id]; store.saveAccounts(all); providers.delete(id); quotas.delete(id); changed() }

const listeners = new Set()
export const onCloudChange = fn => listeners.add(fn)
const changed = () => { for (const fn of listeners) try { fn() } catch {} }

/* ---------- drives this computer already has ---------- */

const isDir = p => stat(p).then(s => s.isDirectory(), () => false)
const slug = s => String(s).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)

// Folders the cloud apps keep in sync. letters are the drive letters Windows lists: Google Drive for desktop
// shows up as one (G:) with a "My Drive" folder in it. Never reads a file in them, only checks they're there.
export async function findMounted({ home = os.homedir(), env = process.env, platform = process.platform, letters = [] } = {}) {
  const found = [], seen = new Set()
  const add = async (cloud, label, p, id) => {
    if (!p) return
    const key = path.resolve(p).toLowerCase()
    if (seen.has(key) || !(await isDir(p))) return
    seen.add(key)
    let base = id || slug(label) || cloud, n = 2
    while (found.some(f => f.id === base)) base = `${id || slug(label)}-${n++}`
    found.push({ id: base, label, cloud, path: p })
  }
  const names = await readdir(home).catch(() => [])
  if (platform === 'win32') {
    for (const k of ['OneDriveConsumer', 'OneDriveCommercial', 'OneDrive']) if (env[k]) await add('onedrive', path.basename(env[k]), env[k])
    for (const n of names.filter(n => /^OneDrive( - .+)?$/i.test(n))) await add('onedrive', n, path.join(home, n))
    for (const file of [env.APPDATA, env.LOCALAPPDATA].filter(Boolean).map(d => path.join(d, 'Dropbox', 'info.json'))) {
      const info = await readFile(file, 'utf8').then(JSON.parse, () => null)
      if (info?.personal?.path) await add('dropbox', 'Dropbox', info.personal.path)
      if (info?.business?.path) await add('dropbox', 'Dropbox (Business)', info.business.path)
    }
  }
  if (platform === 'darwin') {
    const cs = path.join(home, 'Library', 'CloudStorage')
    for (const n of (await readdir(cs).catch(() => [])).sort()) {
      const p = path.join(cs, n)
      if (/^OneDrive/i.test(n)) await add('onedrive', /^OneDrive(-Personal)?$/i.test(n) ? 'OneDrive' : `OneDrive - ${n.replace(/^OneDrive-/i, '')}`, p)
      else if (/^GoogleDrive-/i.test(n)) await add('gdrive', 'Google Drive', (await isDir(path.join(p, 'My Drive'))) ? path.join(p, 'My Drive') : p)
      else if (/^Dropbox/i.test(n)) await add('dropbox', n.replace(/^Dropbox-?/i, '') ? `Dropbox (${n.replace(/^Dropbox-?/i, '')})` : 'Dropbox', p)
      else if (/^Box/i.test(n)) await add('box', 'Box', p)
    }
  }
  if (names.includes('Dropbox')) await add('dropbox', 'Dropbox', path.join(home, 'Dropbox'))
  if (names.includes('My Drive')) await add('gdrive', 'Google Drive', path.join(home, 'My Drive'))
  if (names.includes('Google Drive')) await add('gdrive', 'Google Drive', path.join(home, 'Google Drive'))
  if (names.includes('Box')) await add('box', 'Box', path.join(home, 'Box'))
  if (platform === 'linux') for (const [n, cloud] of [['Nextcloud', 'webdav'], ['pCloudDrive', 'pcloud']]) if (names.includes(n)) await add(cloud, n.replace('Drive', ''), path.join(home, n))
  // Google Drive for desktop's own drive letter.
  const drives = []
  if (platform === 'win32') for (const l of letters) if (/^[A-Z]:$/i.test(l) && await isDir(`${l}\\My Drive`)) drives.push({ letter: l.toUpperCase(), cloud: 'gdrive', label: 'Google Drive' })
  return { folders: found, drives }
}
export const hiddenMounts = () => new Set(store.hidden())

/* ---------- signed-in drives, as the Files tab sees them ---------- */

const quotas = new Map() // id -> { at, size, free }
const quotaRuns = new Map()
function quota(id) {
  const q = quotas.get(id)
  if ((!q || Date.now() - q.at > QUOTA_AGE) && !quotaRuns.has(id)) {
    const p = providerFor(id)
    quotaRuns.set(id, (p?.quota ? p.quota() : Promise.resolve(null)).then(v => quotas.set(id, { at: Date.now(), ...v }), e => quotas.set(id, { at: Date.now(), error: e.message })).finally(() => quotaRuns.delete(id)))
  }
  return q || {}
}
// Answers at once from what's known; space numbers arrive on a later scan.
export function apiDrives() {
  return accounts().map(([id, a]) => {
    const P = PROVIDERS[a.provider], q = quota(id)
    return { id: `@${id}`, label: a.label || P.name, account: a.account || '', type: 'Cloud', cloud: a.provider, online: true, bin: !!P.bin, binName: P.bin, size: q.size || 0, free: q.free || 0, error: q.error || '' }
  })
}

const providers = new Map()
export function providerFor(id) {
  const a = account(id)
  if (!a) return null
  if (!providers.has(id)) providers.set(id, { google: googleDrive, onedrive: oneDrive, dropbox, webdav }[a.provider === 'gdrive' ? 'google' : a.provider](id))
  return providers.get(id)
}

/* ---------- tokens ---------- */

const refreshing = new Map()
async function tokenFor(id) {
  const a = account(id)
  if (!a) throw fail('That drive was disconnected', 404)
  const t = a._oauth
  if (!t?.accessToken) throw fail(`${a.label || PROVIDERS[a.provider].name} needs signing in again. Open Cloud Drives on the Files tab.`, 409)
  if (!t.until || t.until > Date.now() + 60e3) return t.accessToken
  if (!refreshing.has(id)) refreshing.set(id, refresh(id, a).finally(() => refreshing.delete(id)))
  return refreshing.get(id)
}
async function refresh(id, a) {
  const P = PROVIDERS[a.provider], t = a._oauth
  const again = fail(`${a.label || P.name} needs signing in again. Open Cloud Drives on the Files tab.`, 409)
  if (!t.refreshToken) throw again
  const form = { grant_type: 'refresh_token', refresh_token: t.refreshToken, client_id: a.clientId || '', ...(a.clientSecret ? { client_secret: a.clientSecret } : {}), ...(P.scopes && a.provider === 'onedrive' ? { scope: P.scopes.join(' ') } : {}) }
  const r = await fetch(P.tokenUrl.replace('{tenant}', encodeURIComponent(a.tenant || 'consumers')), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(T), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(form).toString() }).catch(() => null)
  const j = r ? await r.json().catch(() => ({})) : {}
  if (!r?.ok || !j.access_token) {
    if (!r || r.status >= 500) throw fail(`${P.name} didn’t answer. Try again in a moment.`, 502)
    throw again
  }
  const next = { ...a, _oauth: { accessToken: j.access_token, refreshToken: j.refresh_token || t.refreshToken, until: j.expires_in ? Date.now() + j.expires_in * 1000 : 0 } }
  store.saveAccounts({ ...store.accounts(), [id]: next })
  return next._oauth.accessToken
}
const forceRefresh = id => { const a = account(id); if (a?._oauth) store.saveAccounts({ ...store.accounts(), [id]: { ...a, _oauth: { ...a._oauth, until: 1 } } }) }

// The one place a token meets a request. A redirect is followed without it, and only a download is redirected.
async function call(id, url, init = {}, retry = true) {
  const a = account(id)
  const auth = a.provider === 'webdav' ? `Basic ${Buffer.from(`${a.user}:${a.password}`).toString('base64')}` : `Bearer ${await tokenFor(id)}`
  const signal = init.timeout === 0 ? init.signal : AbortSignal.timeout(init.timeout || T)
  let r
  try {
    r = await fetch(url, { method: init.method || 'GET', headers: { 'user-agent': 'local-hub', ...init.headers, authorization: auth }, body: init.body, redirect: 'manual', signal })
  } catch (e) {
    throw fail(e.name === 'TimeoutError' ? `${PROVIDERS[a.provider].name} took too long to answer` : `Couldn’t reach ${PROVIDERS[a.provider].name}${e.cause?.code ? ` (${e.cause.code})` : ''}`, 502)
  }
  if (r.status === 401 && retry && a._oauth?.refreshToken) { forceRefresh(id); return call(id, url, init, false) }
  const to = r.status >= 300 && r.status < 400 && r.headers.get('location')
  if (to) {
    const next = new URL(to, url)
    if (next.protocol !== 'https:' && a.provider !== 'webdav') throw fail('The service sent the download somewhere unencrypted, so it was stopped', 502)
    // The same host gets the login again (WebDAV moves folders with a slash); any other host gets none.
    const same = next.host === new URL(url).host
    const headers = { ...(init.headers?.range ? { range: init.headers.range } : {}), ...(same ? { authorization: auth } : {}) }
    if (init.method && init.method !== 'GET' && !same) throw fail('The service redirected a change, so it wasn’t sent again', 502)
    return fetch(next, { method: init.method || 'GET', headers, body: same ? init.body : undefined, redirect: 'follow', signal })
  }
  return r
}

// What the service said went wrong, in a few words, with nothing secret in it.
async function failFrom(r, name) {
  const text = await r.text().catch(() => '')
  let j = null
  try { j = JSON.parse(text) } catch {}
  const said = clean(j?.error?.message || j?.error_summary || j?.error_description || (typeof j?.error === 'string' ? j.error : '') || /<(?:\w+:)?message>([^<]{1,200})</i.exec(text)?.[1] || '', 160)
  if (r.status === 404 || /not_found/.test(said)) return fail('That isn’t there any more', 404)
  if (r.status === 409 && /conflict|already exists|nameAlreadyExists/i.test(`${said} ${text.slice(0, 400)}`)) return fail('Something with that name is already there', 409)
  if (r.status === 412) return fail('Something with that name is already there', 409)
  if (r.status === 401) return fail(`${name} needs signing in again. Open Cloud Drives on the Files tab.`, 409)
  if (r.status === 403) return fail(`${name} refused that${said ? `: ${said}` : ''}`, 403)
  if (r.status === 507 || /insufficient_space|quotaExceeded|storageQuotaExceeded/i.test(said)) return fail(`${name} is full`, 409)
  if (r.status === 429) return fail(`${name} asked the hub to slow down. Try again in a minute.`, 429)
  return fail(`${name} said no${said ? `: ${said}` : ` (HTTP ${r.status})`}`, r.status === 400 ? 400 : r.status === 409 ? 409 : 502)
}
async function ok(r, name) { if (!r.ok) throw await failFrom(r, name); return r }
async function json(r, name) { await ok(r, name); return r.json() }

/* ---------- paths ---------- */

function relOf(r) {
  const parts = String(r || '').split('/').filter(Boolean)
  if (parts.some(p => p === '.' || p === '..')) throw fail('That path isn’t allowed')
  return parts.join('/')
}
const parentOf = r => r.split('/').slice(0, -1).join('/')
const baseOf = r => r.split('/').pop()
const joinRel = (a, b) => (a ? `${a}/${b}` : b)
function checkName(name) {
  name = String(name ?? '').trim()
  if (!name || name === '.' || name === '..' || /[\\/:*?"<>|]/.test(name) || name.length > 255) throw fail('That name isn’t allowed')
  return name
}
const notRoot = (r, label) => { if (!r) throw fail(`${label} itself can’t be changed`) ; return r }
// "Report.pdf" taken: "Report (2).pdf", and so on.
function freeName(name, taken) {
  const have = new Set([...taken].map(n => n.toLowerCase()))
  if (!have.has(name.toLowerCase())) return name
  const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; i < 1000; i++) if (!have.has(`${stem} (${i})${ext}`.toLowerCase())) return `${stem} (${i})${ext}`
  throw fail('Too many files with that name')
}
const sortEntries = l => l.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true }))
const shown = n => !n.startsWith('.') && !/^(desktop\.ini|thumbs\.db|\.ds_store)$/i.test(n)
function decodeText(buf) {
  if (buf.includes(0)) throw fail('Not a text file')
  return new TextDecoder('utf-8', { fatal: true }).decode(buf)
}
const bodyOf = async r => Buffer.from(await r.arrayBuffer())

// Streams a download to the page, keeping the service's part-of-a-file answer so video can be skipped through.
function pipeOut(r, res, name, download, head, size) {
  const len = r.headers.get('content-length'), range = r.headers.get('content-range')
  head(res, name, download, len != null ? Number(len) : size, { ...(range && r.status === 206 ? { 'content-range': range } : {}), 'accept-ranges': 'bytes' })
  if (!r.body) return res.end()
  const s = Readable.fromWeb(r.body)
  s.on('error', () => res.destroy())
  res.on('close', () => s.destroy())
  s.pipe(res)
}

/* ---------- Google Drive ---------- */

const FOLDER = 'application/vnd.google-apps.folder'
function googleDrive(id) {
  const name = 'Google Drive', B = () => `${BASES.google}/drive/v3`, U = () => `${BASES.google}/upload/drive/v3`
  const ids = new Map() // path -> file id, filled as folders are opened
  const meta = new Map() // file id -> { name, parent }
  const q = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const get = async (u, init) => json(await call(id, u, init), name)
  const send = async (u, method, body, init = {}) => json(await call(id, u, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...init }), name)
  const forget = r => { for (const k of [...ids.keys()]) if (k === r || k.startsWith(`${r}/`)) ids.delete(k) }
  async function childNamed(parent, n) {
    const j = await get(`${B()}/files?${new URLSearchParams({ q: `'${q(parent)}' in parents and name = '${q(n)}' and trashed = false`, fields: 'files(id,name,mimeType,size,modifiedTime)', pageSize: '10' })}`)
    return j.files?.[0] || null
  }
  async function idOf(r) {
    if (!r) return 'root'
    if (ids.has(r)) return ids.get(r)
    const f = await childNamed(await idOf(parentOf(r)), baseOf(r))
    if (!f) throw fail(`“${baseOf(r)}” isn’t there any more`, 404)
    ids.set(r, f.id)
    return f.id
  }
  const native = f => f.mimeType?.startsWith('application/vnd.google-apps.') && f.mimeType !== FOLDER
  const entry = f => ({ name: f.name, dir: f.mimeType === FOLDER, size: Number(f.size || 0), mtime: Date.parse(f.modifiedTime) || 0, ...(native(f) ? { google: f.mimeType.split('.').pop() } : {}) })
  async function children(parent) {
    const out = []
    let token = ''
    do {
      const j = await get(`${B()}/files?${new URLSearchParams({ q: `'${q(parent)}' in parents and trashed = false`, fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime)', pageSize: '1000', ...(token ? { pageToken: token } : {}) })}`)
      out.push(...(j.files || []))
      token = j.nextPageToken || ''
    } while (token && out.length < 20_000)
    return out
  }
  async function absent(parent, n) { if (await childNamed(parent, n)) throw fail(`“${n}” already exists there`, 409) }
  let rootId = ''
  async function pathOf(fileId, depth = 0) {
    rootId ||= (await get(`${B()}/files/root?fields=id`)).id
    if (fileId === rootId) return ''
    if (depth > 40) throw fail('That folder is too deep')
    let m = meta.get(fileId)
    if (!m) { const f = await get(`${B()}/files/${encodeURIComponent(fileId)}?fields=name,parents`); m = { name: f.name, parent: f.parents?.[0] || '' }; meta.set(fileId, m) }
    if (!m.parent) return null // shared with you, outside My Drive
    const up = await pathOf(m.parent, depth + 1)
    return up == null ? null : joinRel(up, m.name)
  }
  async function info(r) { return get(`${B()}/files/${encodeURIComponent(await idOf(r))}?fields=id,name,mimeType,size,modifiedTime,parents`) }
  return {
    async quota() {
      const j = await get(`${B()}/about?fields=storageQuota(limit,usage)`)
      const size = Number(j.storageQuota?.limit || 0), used = Number(j.storageQuota?.usage || 0)
      return { size, free: size ? Math.max(0, size - used) : 0 }
    },
    async list({ path: r }) {
      r = relOf(r)
      const parent = await idOf(r)
      const files = (await children(parent)).filter(f => shown(f.name))
      for (const f of files) if (!ids.has(joinRel(r, f.name))) ids.set(joinRel(r, f.name), f.id)
      return { path: r, entries: sortEntries(files.map(entry)) }
    },
    async search({ path: r, q: text }) {
      r = relOf(r)
      const j = await get(`${B()}/files?${new URLSearchParams({ q: `name contains '${q(text)}' and trashed = false`, fields: 'files(id,name,mimeType,size,modifiedTime,parents)', pageSize: '60' })}`)
      const results = []
      for (const f of j.files || []) {
        if (f.parents?.[0]) meta.set(f.id, { name: f.name, parent: f.parents[0] })
        const p = await pathOf(f.id).catch(() => null)
        if (p != null && (!r || p.startsWith(`${r}/`))) results.push({ ...entry(f), path: p })
      }
      return { results, partial: false }
    },
    async mkdir({ path: r, name: n }) {
      r = relOf(r); n = checkName(n)
      const parent = await idOf(r)
      await absent(parent, n)
      const f = await send(`${B()}/files?fields=id`, 'POST', { name: n, mimeType: FOLDER, parents: [parent] })
      ids.set(joinRel(r, n), f.id)
      return { path: joinRel(r, n) }
    },
    async rename({ path: r, name: n }) {
      r = notRoot(relOf(r), name); n = checkName(n)
      if (n === baseOf(r)) return { path: r }
      const f = await info(r)
      if (n.toLowerCase() !== baseOf(r).toLowerCase()) await absent(f.parents?.[0] || 'root', n)
      await send(`${B()}/files/${encodeURIComponent(f.id)}?fields=id`, 'PATCH', { name: n })
      forget(r)
      return { path: joinRel(parentOf(r), n) }
    },
    async move({ paths, to }) {
      to = relOf(to)
      const dest = await idOf(to), moved = []
      for (const raw of paths || []) {
        const r = notRoot(relOf(raw), name)
        if (to === r || to.startsWith(`${r}/`)) throw fail(`Can’t move “${baseOf(r)}” into itself`)
        if (parentOf(r) === to) continue
        const f = await info(r)
        await absent(dest, f.name)
        await send(`${B()}/files/${encodeURIComponent(f.id)}?${new URLSearchParams({ addParents: dest, removeParents: (f.parents || []).join(','), fields: 'id' })}`, 'PATCH', {})
        forget(r)
        moved.push(joinRel(to, f.name))
      }
      return { moved }
    },
    async delete({ paths }) {
      const items = (paths || []).map(p => notRoot(relOf(p), name))
      if (!items.length) throw fail('Nothing to delete')
      for (const r of items) { await send(`${B()}/files/${encodeURIComponent(await idOf(r))}?fields=id`, 'PATCH', { trashed: true }); forget(r) }
      return { deleted: items, trash: PROVIDERS.gdrive.bin }
    },
    async text({ path: r }) {
      const f = await info(notRoot(relOf(r), name))
      if (native(f)) throw fail('That’s a Google document; open it in Google')
      if (Number(f.size) > TEXT_LIMIT) throw fail('Too big to edit here (over 1 MB)')
      const buf = await bodyOf(await ok(await call(id, `${B()}/files/${encodeURIComponent(f.id)}?alt=media`), name))
      return { text: decodeText(buf), mtime: Date.parse(f.modifiedTime) || 0, size: buf.length, bom: buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF }
    },
    async write({ path: r, text, mtime }) {
      const f = await info(notRoot(relOf(r), name))
      if (mtime && Math.abs((Date.parse(f.modifiedTime) || 0) - mtime) > 2) throw fail('The file changed since you opened it', 409)
      const out = await json(await call(id, `${U()}/files/${encodeURIComponent(f.id)}?uploadType=media&fields=modifiedTime`, { method: 'PATCH', headers: { 'content-type': 'text/plain; charset=utf-8' }, body: String(text ?? '') }), name)
      return { mtime: Date.parse(out.modifiedTime) || Date.now() }
    },
    async upload({ path: r, name: n, body, rename }) {
      r = relOf(r); n = checkName(n)
      const parent = await idOf(r)
      if (rename) n = freeName(n, (await children(parent)).map(f => f.name))
      else await absent(parent, n)
      const b = `hub${crypto.randomBytes(12).toString('hex')}`
      const multipart = Buffer.concat([Buffer.from(`--${b}\r\ncontent-type: application/json; charset=utf-8\r\n\r\n${JSON.stringify({ name: n, parents: [parent] })}\r\n--${b}\r\ncontent-type: application/octet-stream\r\n\r\n`), body, Buffer.from(`\r\n--${b}--`)])
      const f = await json(await call(id, `${U()}/files?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${b}` }, body: multipart, timeout: 10 * 60e3 }), name)
      ids.set(joinRel(r, n), f.id)
      return { path: joinRel(r, n) }
    },
    async raw(r, res, download, range, head) {
      const f = await info(notRoot(relOf(r), name))
      if (f.mimeType === FOLDER) throw fail('not a file')
      const ac = new AbortController()
      res.on('close', () => ac.abort())
      if (native(f)) {
        // Docs, Sheets and Slides have no file of their own; they come as a PDF.
        const x = await ok(await call(id, `${B()}/files/${encodeURIComponent(f.id)}/export?mimeType=application%2Fpdf`, { timeout: 0, signal: ac.signal }), name)
        return pipeOut(x, res, `${f.name}.pdf`, download, head)
      }
      const x = await ok(await call(id, `${B()}/files/${encodeURIComponent(f.id)}?alt=media`, { headers: range && !download ? { range } : {}, timeout: 0, signal: ac.signal }), name)
      pipeOut(x, res, f.name, download, head, Number(f.size))
    },
  }
}

/* ---------- OneDrive (Microsoft Graph) ---------- */

function oneDrive(id) {
  const name = 'OneDrive'
  const enc = r => r.split('/').map(encodeURIComponent).join('/')
  const item = r => (r ? `${BASES.graph}/me/drive/root:/${enc(r)}:` : `${BASES.graph}/me/drive/root`)
  const sub = (r, tail) => `${item(r)}/${tail}`
  const get = async u => json(await call(id, u), name)
  const send = async (u, method, body) => { const r = await call(id, u, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); await ok(r, name); return r.status === 204 ? {} : r.json().catch(() => ({})) }
  const SEL = '$select=id,name,size,folder,file,lastModifiedDateTime'
  const entry = i => ({ name: i.name, dir: !!i.folder, size: Number(i.size || 0), mtime: Date.parse(i.lastModifiedDateTime) || 0, ...(i.folder ? { count: i.folder.childCount } : {}) })
  const graphHost = () => new URL(BASES.graph).host
  async function children(r) {
    const out = []
    let u = `${sub(r, 'children')}?${SEL}&$top=999`
    while (u && out.length < 20_000) {
      // The next page's address comes from the service; it gets the token only if it's Graph's own.
      if (new URL(u).host !== graphHost()) throw fail('OneDrive sent the next page somewhere else, so it was stopped', 502)
      const j = await get(u)
      out.push(...(j.value || []))
      u = j['@odata.nextLink'] || ''
    }
    return out
  }
  return {
    async quota() { const j = await get(`${BASES.graph}/me/drive?$select=quota`); return { size: Number(j.quota?.total || 0), free: Number(j.quota?.remaining || 0) } },
    async list({ path: r }) {
      r = relOf(r)
      return { path: r, entries: sortEntries((await children(r)).filter(i => shown(i.name)).map(entry)) }
    },
    async search({ path: r, q }) {
      r = relOf(r)
      const j = await get(`${sub(r, `search(q='${encodeURIComponent(String(q).replace(/'/g, "''"))}')`)}?${SEL},parentReference&$top=60`)
      const results = []
      for (const i of j.value || []) {
        const at = /root:(.*)$/.exec(i.parentReference?.path || '')
        if (!at) continue
        const p = joinRel(relOf(decodeURIComponent(at[1])), i.name)
        if (!r || p.startsWith(`${r}/`)) results.push({ ...entry(i), path: p })
      }
      return { results: results.slice(0, RESULTS), partial: false }
    },
    async mkdir({ path: r, name: n }) {
      r = relOf(r); n = checkName(n)
      await send(sub(r, 'children'), 'POST', { name: n, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' })
      return { path: joinRel(r, n) }
    },
    async rename({ path: r, name: n }) {
      r = notRoot(relOf(r), name); n = checkName(n)
      if (n !== baseOf(r)) await send(item(r), 'PATCH', { name: n })
      return { path: joinRel(parentOf(r), n) }
    },
    async move({ paths, to }) {
      to = relOf(to)
      const dest = await get(`${item(to)}?$select=id,folder`)
      if (!dest.folder) throw fail('Move target isn’t a folder')
      const moved = []
      for (const raw of paths || []) {
        const r = notRoot(relOf(raw), name)
        if (to === r || to.startsWith(`${r}/`)) throw fail(`Can’t move “${baseOf(r)}” into itself`)
        if (parentOf(r) === to) continue
        await send(`${item(r)}?@microsoft.graph.conflictBehavior=fail`, 'PATCH', { parentReference: { id: dest.id } })
        moved.push(joinRel(to, baseOf(r)))
      }
      return { moved }
    },
    async delete({ paths }) {
      const items = (paths || []).map(p => notRoot(relOf(p), name))
      if (!items.length) throw fail('Nothing to delete')
      for (const r of items) await ok(await call(id, item(r), { method: 'DELETE' }), name)
      return { deleted: items, trash: PROVIDERS.onedrive.bin }
    },
    async text({ path: r }) {
      r = notRoot(relOf(r), name)
      const i = await get(`${item(r)}?${SEL}`)
      if (i.folder) throw fail('Not a text file')
      if (Number(i.size) > TEXT_LIMIT) throw fail('Too big to edit here (over 1 MB)')
      const buf = await bodyOf(await ok(await call(id, sub(r, 'content')), name))
      return { text: decodeText(buf), mtime: Date.parse(i.lastModifiedDateTime) || 0, size: buf.length, bom: buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF }
    },
    async write({ path: r, text, mtime }) {
      r = notRoot(relOf(r), name)
      if (mtime) { const i = await get(`${item(r)}?${SEL}`); if (Math.abs((Date.parse(i.lastModifiedDateTime) || 0) - mtime) > 2) throw fail('The file changed since you opened it', 409) }
      const out = await json(await call(id, sub(r, 'content'), { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: String(text ?? '') }), name)
      return { mtime: Date.parse(out.lastModifiedDateTime) || Date.now() }
    },
    async upload({ path: r, name: n, body, rename }) {
      r = relOf(r); n = checkName(n)
      const out = await json(await call(id, `${item(joinRel(r, n))}/content?@microsoft.graph.conflictBehavior=${rename ? 'rename' : 'fail'}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body, timeout: 10 * 60e3 }), name)
      return { path: joinRel(r, out.name || n) }
    },
    async raw(r, res, download, range, head) {
      r = notRoot(relOf(r), name)
      const i = await get(`${item(r)}?${SEL}`)
      if (i.folder) throw fail('not a file')
      const ac = new AbortController()
      res.on('close', () => ac.abort())
      pipeOut(await ok(await call(id, sub(r, 'content'), { headers: range && !download ? { range } : {}, timeout: 0, signal: ac.signal }), name), res, i.name, download, head, Number(i.size))
    },
  }
}

/* ---------- Dropbox ---------- */

// Dropbox-API-Arg is a header, so anything past ASCII is written as \u escapes.
const dbxArg = v => JSON.stringify(v).replace(/[\u007f-￿]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
function dropbox(id) {
  const name = 'Dropbox'
  const dp = r => (r ? `/${r}` : '')
  const rpc = async (ep, args) => json(await call(id, `${BASES.dbxApi}/${ep}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: args === null ? 'null' : JSON.stringify(args) }), name)
  const entry = m => ({ name: m.name, dir: m['.tag'] === 'folder', size: Number(m.size || 0), mtime: Date.parse(m.server_modified || m.client_modified) || 0 })
  const relFrom = m => relOf(m.path_display || m.path_lower || '')
  const download = (r, headers = {}, more = {}) => call(id, `${BASES.dbxContent}/files/download`, { method: 'POST', headers: { 'dropbox-api-arg': dbxArg({ path: dp(r) }), ...headers }, ...more })
  return {
    async quota() {
      const j = await rpc('users/get_space_usage', null)
      const size = Number(j.allocation?.allocated || 0)
      return { size, free: size ? Math.max(0, size - Number(j.used || 0)) : 0 }
    },
    async list({ path: r }) {
      r = relOf(r)
      let j = await rpc('files/list_folder', { path: dp(r), limit: 2000 })
      const out = [...j.entries]
      while (j.has_more && out.length < 20_000) { j = await rpc('files/list_folder/continue', { cursor: j.cursor }); out.push(...j.entries) }
      return { path: r, entries: sortEntries(out.filter(m => m['.tag'] !== 'deleted' && shown(m.name)).map(entry)) }
    },
    async search({ path: r, q }) {
      r = relOf(r)
      const j = await rpc('files/search_v2', { query: String(q).slice(0, 1000), options: { ...(r ? { path: dp(r) } : {}), max_results: 100 } })
      return { results: (j.matches || []).map(x => x.metadata?.metadata).filter(Boolean).map(m => ({ ...entry(m), path: relFrom(m) })), partial: !!j.has_more }
    },
    async mkdir({ path: r, name: n }) {
      r = relOf(r); n = checkName(n)
      const j = await rpc('files/create_folder_v2', { path: dp(joinRel(r, n)), autorename: false })
      return { path: relFrom(j.metadata) || joinRel(r, n) }
    },
    async rename({ path: r, name: n }) {
      r = notRoot(relOf(r), name); n = checkName(n)
      if (n === baseOf(r)) return { path: r }
      await rpc('files/move_v2', { from_path: dp(r), to_path: dp(joinRel(parentOf(r), n)), autorename: false })
      return { path: joinRel(parentOf(r), n) }
    },
    async move({ paths, to }) {
      to = relOf(to)
      const moved = []
      for (const raw of paths || []) {
        const r = notRoot(relOf(raw), name)
        if (to === r || to.startsWith(`${r}/`)) throw fail(`Can’t move “${baseOf(r)}” into itself`)
        if (parentOf(r) === to) continue
        await rpc('files/move_v2', { from_path: dp(r), to_path: dp(joinRel(to, baseOf(r))), autorename: false })
        moved.push(joinRel(to, baseOf(r)))
      }
      return { moved }
    },
    async delete({ paths }) {
      const items = (paths || []).map(p => notRoot(relOf(p), name))
      if (!items.length) throw fail('Nothing to delete')
      for (const r of items) await rpc('files/delete_v2', { path: dp(r) })
      return { deleted: items, trash: PROVIDERS.dropbox.bin }
    },
    async text({ path: r }) {
      r = notRoot(relOf(r), name)
      const m = await rpc('files/get_metadata', { path: dp(r) })
      if (m['.tag'] !== 'file') throw fail('Not a text file')
      if (Number(m.size) > TEXT_LIMIT) throw fail('Too big to edit here (over 1 MB)')
      const buf = await bodyOf(await ok(await download(r), name))
      return { text: decodeText(buf), mtime: Date.parse(m.server_modified) || 0, size: buf.length, bom: buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF }
    },
    async write({ path: r, text, mtime }) {
      r = notRoot(relOf(r), name)
      if (mtime) { const m = await rpc('files/get_metadata', { path: dp(r) }); if (Math.abs((Date.parse(m.server_modified) || 0) - mtime) > 2) throw fail('The file changed since you opened it', 409) }
      const out = await json(await call(id, `${BASES.dbxContent}/files/upload`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'dropbox-api-arg': dbxArg({ path: dp(r), mode: 'overwrite', mute: true }) }, body: String(text ?? '') }), name)
      return { mtime: Date.parse(out.server_modified) || Date.now() }
    },
    async upload({ path: r, name: n, body, rename }) {
      r = relOf(r); n = checkName(n)
      const out = await json(await call(id, `${BASES.dbxContent}/files/upload`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'dropbox-api-arg': dbxArg({ path: dp(joinRel(r, n)), mode: 'add', autorename: !!rename, mute: true }) }, body, timeout: 10 * 60e3 }), name)
      return { path: relFrom(out) || joinRel(r, n) }
    },
    async raw(r, res, download_, range, head) {
      r = notRoot(relOf(r), name)
      const ac = new AbortController()
      res.on('close', () => ac.abort())
      const x = await ok(await download(r, range && !download_ ? { range } : {}, { timeout: 0, signal: ac.signal }), name)
      let size
      try { size = Number(JSON.parse(x.headers.get('dropbox-api-result') || '{}').size) || undefined } catch {}
      pipeOut(x, res, baseOf(r), download_, head, size)
    },
  }
}

/* ---------- WebDAV ---------- */

const PROPS = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>'
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&')
// Any namespace prefix (d:, D:, lp1:) or none.
export function parseMultistatus(xml) {
  const out = []
  for (const part of String(xml).split(/<(?:[\w-]+:)?response[\s>]/i).slice(1)) {
    const href = /<(?:[\w-]+:)?href[^>]*>([^<]*)</i.exec(part)?.[1]
    if (!href) continue
    const ok = !/<(?:[\w-]+:)?status>[^<]*\s(404|403)\s/i.test(part.split(/<(?:[\w-]+:)?propstat[\s>]/i)[1] || '')
    out.push({
      href: unxml(href.trim()),
      dir: /<(?:[\w-]+:)?collection\s*\/?>/i.test(part),
      size: Number(/<(?:[\w-]+:)?getcontentlength[^>]*>\s*(\d+)/i.exec(part)?.[1] || 0),
      mtime: Date.parse(/<(?:[\w-]+:)?getlastmodified[^>]*>([^<]*)</i.exec(part)?.[1] || '') || 0,
      ok,
    })
  }
  return out
}
function webdav(id) {
  const a = () => account(id)
  const name = () => a()?.label || 'WebDAV'
  const base = () => new URL(a().url.replace(/\/*$/, '/'))
  const href = (r, dir) => new URL(`${r.split('/').filter(Boolean).map(encodeURIComponent).join('/')}${dir && r ? '/' : ''}`, base()).href
  const dav = (r, method, headers = {}, more = {}) => call(id, href(r, method === 'PROPFIND' || method === 'MKCOL'), { method, headers, ...more })
  async function propfind(r, depth) {
    const x = await dav(r, 'PROPFIND', { depth: String(depth), 'content-type': 'application/xml; charset=utf-8' }, { body: PROPS })
    if (x.status !== 207) throw await failFrom(x, name())
    return parseMultistatus(await x.text())
  }
  const pathOfHref = h => decodeURIComponent(new URL(h, base()).pathname).replace(/\/+$/, '')
  async function exists(r) {
    const x = await dav(r, 'PROPFIND', { depth: '0', 'content-type': 'application/xml; charset=utf-8' }, { body: PROPS })
    if (x.status === 404) return false
    if (x.status === 207) return true
    throw await failFrom(x, name())
  }
  async function list(r) {
    const self = pathOfHref(href(r, true))
    return (await propfind(r, 1)).filter(e => e.ok && pathOfHref(e.href) !== self).map(e => ({ name: decodeURIComponent(e.href.replace(/\/+$/, '').split('/').pop()), dir: e.dir, size: e.size, mtime: e.mtime })).filter(e => e.name && shown(e.name))
  }
  return {
    async check() { await propfind('', 0) },
    async list({ path: r }) { r = relOf(r); return { path: r, entries: sortEntries(await list(r)) } },
    // Folder by folder, for a few seconds at most.
    async search({ path: r, q }) {
      q = String(q || '').toLowerCase()
      const queue = [relOf(r)], results = [], end = Date.now() + 4000
      while (queue.length && results.length < RESULTS && Date.now() < end) {
        const dir = queue.shift()
        for (const e of await list(dir).catch(() => [])) {
          const p = joinRel(dir, e.name)
          if (e.dir) queue.push(p)
          if (e.name.toLowerCase().includes(q)) results.push({ ...e, path: p })
        }
      }
      return { results, partial: queue.length > 0 }
    },
    async mkdir({ path: r, name: n }) {
      r = relOf(r); n = checkName(n)
      const x = await dav(joinRel(r, n), 'MKCOL')
      if (x.status === 405) throw fail(`“${n}” already exists there`, 409)
      await ok(x, name())
      return { path: joinRel(r, n) }
    },
    async rename({ path: r, name: n }) {
      r = notRoot(relOf(r), name()); n = checkName(n)
      if (n === baseOf(r)) return { path: r }
      const to = joinRel(parentOf(r), n)
      await ok(await dav(r, 'MOVE', { destination: href(to), overwrite: 'F' }), name())
      return { path: to }
    },
    async move({ paths, to }) {
      to = relOf(to)
      const moved = []
      for (const raw of paths || []) {
        const r = notRoot(relOf(raw), name())
        if (to === r || to.startsWith(`${r}/`)) throw fail(`Can’t move “${baseOf(r)}” into itself`)
        if (parentOf(r) === to) continue
        await ok(await dav(r, 'MOVE', { destination: href(joinRel(to, baseOf(r))), overwrite: 'F' }), name())
        moved.push(joinRel(to, baseOf(r)))
      }
      return { moved }
    },
    async delete() { throw fail(`${name()} has no bin, so the hub won’t delete there. Delete it on the server itself.`) },
    async text({ path: r }) {
      r = notRoot(relOf(r), name())
      const [m] = await propfind(r, 0)
      if (m?.dir) throw fail('Not a text file')
      if (m?.size > TEXT_LIMIT) throw fail('Too big to edit here (over 1 MB)')
      const buf = await bodyOf(await ok(await dav(r, 'GET'), name()))
      return { text: decodeText(buf), mtime: m?.mtime || 0, size: buf.length, bom: buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF }
    },
    async write({ path: r, text, mtime }) {
      r = notRoot(relOf(r), name())
      if (mtime) { const [m] = await propfind(r, 0); if (m?.mtime && Math.abs(m.mtime - mtime) > 1000) throw fail('The file changed since you opened it', 409) }
      await ok(await dav(r, 'PUT', { 'content-type': 'text/plain; charset=utf-8' }, { body: String(text ?? '') }), name())
      const [m] = await propfind(r, 0).catch(() => [])
      return { mtime: m?.mtime || Date.now() }
    },
    async upload({ path: r, name: n, body, rename }) {
      r = relOf(r); n = checkName(n)
      if (rename) n = freeName(n, (await list(r)).map(e => e.name))
      else if (await exists(joinRel(r, n))) throw fail(`“${n}” already exists there`, 409)
      const x = await dav(joinRel(r, n), 'PUT', { 'content-type': 'application/octet-stream', 'if-none-match': '*' }, { body, timeout: 10 * 60e3 })
      if (x.status === 412) throw fail(`“${n}” already exists there`, 409)
      await ok(x, name())
      return { path: joinRel(r, n) }
    },
    async raw(r, res, download, range, head) {
      r = notRoot(relOf(r), name())
      const ac = new AbortController()
      res.on('close', () => ac.abort())
      pipeOut(await ok(await dav(r, 'GET', range && !download ? { range } : {}, { timeout: 0, signal: ac.signal }), name()), res, baseOf(r), download, head)
    },
  }
}

/* ---------- connecting ---------- */

const flows = new Map() // flow id -> sign-in under way
const redirectUri = () => `http://127.0.0.1:${PORT}/api/clouddrives/callback`
const newId = provider => { const all = store.accounts(); let id = provider, n = 2; while (all[id]) id = `${provider}-${n++}`; return id }
function fieldsFrom(P, given) {
  const out = {}
  for (const f of P.fields) {
    const v = clean(given?.[f.name], 2000)
    if (!v && !f.optional) throw fail(`${f.label} is needed`)
    if (/\s/.test(v) && f.name !== 'label') throw fail(`${f.label} has a space in it. Copy it again`)
    out[f.name] = v || f.default || ''
  }
  return out
}
const pageFlow = f => ({ id: f.id, provider: f.provider, state: f.state, message: f.message || '', ...(f.state === 'waiting' ? { userCode: f.userCode, verifyUrl: f.verifyUrl, authorizeUrl: f.authorizeUrl } : {}), ...(f.state === 'done' ? { drive: f.drive } : {}) })
const sweep = () => { for (const [k, f] of flows) if (f.until < Date.now() - 60e3) flows.delete(k) }

// Who it's signed in as, and the first answer that proves the token works.
async function whoIs(provider, token) {
  const h = { authorization: `Bearer ${token}`, 'user-agent': 'local-hub' }
  const go = async (u, init = {}) => {
    const r = await fetch(u, { headers: h, redirect: 'error', signal: AbortSignal.timeout(T), ...init, ...(init.headers ? { headers: { ...h, ...init.headers } } : {}) })
    return json(r, PROVIDERS[provider].name)
  }
  if (provider === 'gdrive') { const j = await go(`${BASES.google}/drive/v3/about?fields=user(emailAddress,displayName)`); return j.user?.emailAddress || j.user?.displayName || '' }
  if (provider === 'onedrive') { const j = await go(`${BASES.graph}/me/drive?$select=owner,driveType`); return j.owner?.user?.email || j.owner?.user?.displayName || '' }
  if (provider === 'dropbox') { const j = await go(`${BASES.dbxApi}/users/get_current_account`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'null' }); return j.email || j.name?.display_name || '' }
  return ''
}
async function finishTokens(f, tj) {
  if (!tj.access_token) throw fail(clean(tj.error_description || tj.error || 'The sign-in was refused', 240))
  const who = await whoIs(f.provider, tj.access_token)
  const id = newId(f.provider), P = PROVIDERS[f.provider]
  saveAccount(id, {
    provider: f.provider, label: P.name, account: clean(who, 120), clientId: f.vals.client_id, ...(f.vals.client_secret ? { clientSecret: f.vals.client_secret } : {}), ...(f.vals.tenant ? { tenant: f.vals.tenant } : {}),
    _oauth: { accessToken: tj.access_token, refreshToken: tj.refresh_token || '', until: tj.expires_in ? Date.now() + tj.expires_in * 1000 : 0 },
  })
  f.state = 'done'
  f.message = who ? `Connected as ${who}` : 'Connected'
  f.drive = `@${id}`
  return f
}

export async function startAdd(provider, given) {
  const P = PROVIDERS[provider]
  if (!P) throw fail('Pick Google Drive, OneDrive, Dropbox or WebDAV')
  const vals = fieldsFrom(P, given)
  sweep()
  if (P.sign === 'basic') {
    let u
    try { u = new URL(vals.url) } catch { throw fail('That address doesn’t look right') }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw fail('The address starts with https:// and has no name or password in it')
    const id = newId(provider)
    saveAccount(id, { provider, label: clean(vals.label, 40) || u.hostname, account: `${vals.user}@${u.hostname}`, url: u.href, user: vals.user, password: vals.password })
    try { await providerFor(id).check() } catch (e) { dropAccount(id); throw e }
    return { state: 'done', message: `Connected to ${u.hostname}`, drive: `@${id}`, ...(u.protocol === 'http:' && !/^(localhost|127\.|10\.|192\.168\.|100\.)/.test(u.hostname) ? { warn: 'That address isn’t encrypted, so the password can be read on the way.' } : {}) }
  }
  const fid = crypto.randomBytes(12).toString('hex')
  if (P.sign === 'device') {
    const url = P.deviceUrl.replace('{tenant}', encodeURIComponent(vals.tenant || 'consumers'))
    const r = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(T), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams({ client_id: vals.client_id, scope: P.scopes.join(' ') }).toString() }).catch(() => null)
    const j = r ? await r.json().catch(() => ({})) : {}
    if (!r?.ok || !j.device_code) throw fail(clean(j.error_description?.split(/\r?\n/)[0] || j.error || `${P.name} wouldn’t start the sign-in`, 240))
    const f = { id: fid, provider, vals, kind: 'device', state: 'waiting', userCode: j.user_code, verifyUrl: /^https:\/\//.test(j.verification_uri || '') ? j.verification_uri : 'https://microsoft.com/devicelogin', until: Date.now() + (j.expires_in || 900) * 1000 }
    flows.set(fid, f)
    const wait = Math.max(5, Number(j.interval) || 5) * 1000
    const poll = async () => {
      if (flows.get(fid) !== f || f.state !== 'waiting') return
      if (Date.now() > f.until) { f.state = 'failed'; f.message = 'The code ran out. Start again.'; return }
      try {
        const t = await fetch(P.tokenUrl.replace('{tenant}', encodeURIComponent(vals.tenant || 'consumers')), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(T), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: vals.client_id, device_code: j.device_code }).toString() })
        const tj = await t.json().catch(() => ({}))
        if (tj.access_token) return void await finishTokens(f, tj).catch(e => { f.state = 'failed'; f.message = e.message })
        if (!['authorization_pending', 'slow_down'].includes(tj.error)) { f.state = 'failed'; f.message = clean(tj.error_description?.split(/\r?\n/)[0] || tj.error || 'The sign-in was refused', 240); return }
      } catch {}
      setTimeout(poll, wait).unref?.()
    }
    setTimeout(poll, wait).unref?.()
    return pageFlow(f)
  }
  const state = crypto.randomBytes(16).toString('hex'), verifier = crypto.randomBytes(32).toString('base64url')
  const url = new URL(P.authorizeUrl)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', vals.client_id)
  url.searchParams.set('redirect_uri', redirectUri())
  url.searchParams.set('state', state)
  if (P.scopes) url.searchParams.set('scope', P.scopes.join(' '))
  url.searchParams.set('code_challenge', crypto.createHash('sha256').update(verifier).digest('base64url'))
  url.searchParams.set('code_challenge_method', 'S256')
  for (const [k, v] of Object.entries(P.extra || {})) url.searchParams.set(k, v)
  const f = { id: fid, provider, vals, kind: 'oauth', state: 'waiting', oauthState: state, verifier, authorizeUrl: url.href, until: Date.now() + FLOW_LIFE }
  flows.set(fid, f)
  return { ...pageFlow(f), redirectUri: redirectUri() }
}

export async function exchange(code, state) {
  const f = [...flows.values()].find(x => x.kind === 'oauth' && x.oauthState === state && x.state === 'waiting' && x.until > Date.now())
  if (!f) throw fail('That sign-in has run out. Start it again from Cloud Drives on the Files tab.')
  f.state = 'exchanging'
  const P = PROVIDERS[f.provider]
  try {
    const form = { grant_type: 'authorization_code', code, redirect_uri: redirectUri(), client_id: f.vals.client_id, code_verifier: f.verifier, ...(f.vals.client_secret ? { client_secret: f.vals.client_secret } : {}) }
    const r = await fetch(P.tokenUrl, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(T), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(form).toString() })
    return await finishTokens(f, await r.json().catch(() => ({})))
  } catch (e) {
    f.state = 'failed'
    f.message = scrubSecrets(e.message)
    throw fail(f.message)
  }
}

async function revoke(a) {
  const t = a._oauth?.refreshToken || a._oauth?.accessToken
  if (!t) return
  const s = AbortSignal.timeout(8000)
  if (a.provider === 'gdrive') await fetch(PROVIDERS.gdrive.revokeUrl, { method: 'POST', signal: s, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t }).toString() }).catch(() => {})
  if (a.provider === 'dropbox' && a._oauth?.accessToken) await fetch(`${BASES.dbxApi}/auth/token/revoke`, { method: 'POST', signal: s, headers: { authorization: `Bearer ${a._oauth.accessToken}` } }).catch(() => {})
}

// What the page may know: names, the account each is signed in as, and how to set one up. Never a token or password.
export async function pageView() {
  const mounted = await findMounted({ letters: [] }).catch(() => ({ folders: [] }))
  const hidden = hiddenMounts()
  const icloud = fs.existsSync(ICLOUD)
  return {
    redirectUri: redirectUri(),
    found: [
      ...mounted.folders.map(m => ({ id: m.id, label: m.label, cloud: m.cloud, where: m.path, shown: !hidden.has(m.id) })),
      ...(icloud ? [{ id: 'iCloud', label: 'iCloud Drive', cloud: 'icloud', where: ICLOUD, shown: addonOn('icloud') }] : []),
    ],
    connected: accounts().map(([id, a]) => ({ id, drive: `@${id}`, provider: a.provider, name: PROVIDERS[a.provider].name, label: a.label || PROVIDERS[a.provider].name, account: a.account || '', error: quotas.get(id)?.error || '' })),
    providers: Object.entries(PROVIDERS).map(([id, P]) => ({ id, name: P.name, sign: P.sign, fields: P.fields.map(f => ({ name: f.name, label: f.label, placeholder: f.placeholder || '', secret: !!f.secret, optional: !!f.optional })), steps: P.steps, note: P.note || '', bin: P.bin })),
  }
}

const page = (title, text) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:16px system-ui;max-width:480px;margin:15vh auto;padding:0 20px;text-align:center"><h1 style="font-size:24px">${title}</h1><p>${text}</p></body>`

export function cloudRoute() {
  return async function route(url, req, res, { send, readBody }) {
    const p = url.pathname
    if (!p.startsWith('/api/clouddrives')) return false
    const out = (v, code = 200) => (send(res, code, v), true)
    const guarded = async fn => { try { return out(await fn()) } catch (e) { return out({ error: scrubSecrets(e.message) }, [400, 403, 404, 409, 429, 502].includes(e.code) ? e.code : 500) } }
    if (p === '/api/clouddrives' && req.method === 'GET') return guarded(pageView)
    if (p === '/api/clouddrives/flow' && req.method === 'GET') return guarded(async () => { const f = flows.get(url.searchParams.get('id') || ''); if (!f) throw fail('That sign-in has run out', 404); return pageFlow(f) })
    if (p === '/api/clouddrives/callback' && req.method === 'GET') {
      res.setHeader('cache-control', 'no-store')
      const code = url.searchParams.get('code'), state = url.searchParams.get('state')
      try {
        if (!code || !state) throw fail(clean(url.searchParams.get('error_description') || url.searchParams.get('error') || 'The sign-in didn’t finish', 200))
        const f = await exchange(code, state)
        return send(res, 200, page('Connected', `${f.message.replace(/[<&]/g, '')}. You can close this tab and go back to the hub.`), 'text/html; charset=utf-8'), true
      } catch (e) {
        return send(res, 400, page('Not connected', scrubSecrets(e.message).replace(/[<&]/g, '')), 'text/html; charset=utf-8'), true
      }
    }
    if (req.method !== 'POST') return out({ error: 'method not allowed' }, 405)
    return guarded(async () => {
      const body = await readBody(req)
      if (p === '/api/clouddrives/add') return startAdd(String(body?.provider || ''), body?.fields)
      if (p === '/api/clouddrives/finish') {
        const f = flows.get(String(body?.flow || ''))
        if (!f || f.kind !== 'oauth') throw fail('That sign-in has run out. Start again.', 404)
        let code = clean(body?.url, 4000), state = f.oauthState
        try { const u = new URL(code); code = u.searchParams.get('code') || ''; state = u.searchParams.get('state') || '' } catch {}
        if (!code) throw fail('That has no sign-in code in it. Copy the whole address from the browser bar')
        return pageFlow(await exchange(code, state))
      }
      if (p === '/api/clouddrives/remove') {
        const id = String(body?.id || '').replace(/^@/, '')
        const a = account(id)
        if (!a) throw fail('That drive isn’t connected', 404)
        dropAccount(id)
        await revoke(a)
        return { ok: true }
      }
      if (p === '/api/clouddrives/rename') {
        const id = String(body?.id || '').replace(/^@/, ''), a = account(id), label = clean(body?.label, 40).replace(/[<>]/g, '')
        if (!a) throw fail('That drive isn’t connected', 404)
        if (!label) throw fail('Give it a name')
        saveAccount(id, { ...a, label })
        return { ok: true }
      }
      if (p === '/api/clouddrives/show') {
        const id = String(body?.id || ''), shown = body?.shown !== false
        if (id === 'iCloud') { saveHubConfig({ addons: { ...(hubConfig().addons || {}), icloud: shown } }); changed(); return { ok: true } }
        if (!/^[A-Za-z][\w-]{0,40}$/.test(id)) throw fail('Pick a drive')
        const h = new Set(store.hidden())
        if (shown) h.delete(id); else h.add(id)
        store.saveHidden([...h])
        changed()
        return { ok: true }
      }
      throw fail('not found', 404)
    })
  }
}
