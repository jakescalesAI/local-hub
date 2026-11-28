// ============================================================================
// LocalHub TV — the Apple TV home screen, with LocalHub inside.
//
// Served by LocalHub at /tv/. On a Fire TV the LocalHub TV app shows this same page from the hub,
// signed in with its device key; on a laptop it's a browser window (npm run tv). Either way it's
// the hub's own: its wallpaper and style, the widgets chosen for the TV in the hub's Home editor
// (the TV view, next to Desktop, iPad and Mobile), and its assistant — the real tabs/chat.js, with
// the browser and every tool the hub's agent has, sharing conversations with the laptop.
//
// Layout and motion are tvOS: a Top Shelf for whatever the top row has in focus, a five-column
// grid of 16:10 icons that lift, tilt and catch the light, and a drop-down from the top right.
//
// What only a TV can do (its installed apps and their art, launching, HDMI inputs, its mic and
// voice) comes from Java through window.LocalHubNative. On a laptop, apps open their websites.
// ============================================================================

import * as Stream from "./stream.js?v=12";
import * as Panel from "./panel.js?v=16";
import * as Clock from "./clock.js?v=5";
import * as Wg from "./widgets.js?v=24";
import * as Files from "./files.js?v=2";
import { createLock } from "./lock.js?v=2";
import * as Remote from "./remote.js?v=5";
import * as Mirror from "./mirror.js?v=4";
// The TV's own assistant screen (assistant.js): the hub's agent and conversation, without the hub's chat UI.
let Assistant = null;

const NATIVE = typeof window.LocalHubNative === "object" && window.LocalHubNative ? window.LocalHubNative : null;
const IN_HUB = location.pathname.startsWith("/tv");
// ?preview: the hub's Home editor shows this page, scaled, as its TV view. It looks and moves the same,
// but opens nothing, listens to nothing and takes no TV commands; the editor pushes its edits in.
const PREVIEW = new URLSearchParams(location.search).has("preview");
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const safeJson = (raw, fallback) => { try { return JSON.parse(raw); } catch { return fallback; } };
const native = (name, ...args) => {
  try { return NATIVE && typeof NATIVE[name] === "function" ? NATIVE[name](...args) : undefined; } catch (err) { console.warn(name, err); return undefined; }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── line icons, SF Symbols style ─────────────────────────────────────────── */
const sym = (d, w = 2) => `<svg class="sym" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const SYM = {
  widgets: sym('<rect x="3.5" y="3.5" width="7" height="7" rx="2.2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2.2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2.2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2.2"/>', 2),
  sort: sym('<path d="M4 6h16M7 12h10M10 18h4"/>', 2.2),
  search: sym('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>', 2.2),
  star: sym('<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>'),
  unstar: sym('<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/><path d="M3 3l18 18"/>'),
  plus: sym('<path d="M12 5v14M5 12h14"/>', 2.4),
  gear: sym('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3 1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8 1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  input: sym('<path d="M4 7h16v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M8 7V4h8v3"/><path d="M12 17v4"/>'),
  power: sym('<path d="M12 3v8"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/>'),
  wifi: sym('<path d="M2.5 9a14 14 0 0 1 19 0"/><path d="M5.8 12.4a9.2 9.2 0 0 1 12.4 0"/><path d="M9 15.7a4.6 4.6 0 0 1 6 0"/><circle cx="12" cy="19" r=".9" fill="currentColor"/>'),
  timer: sym('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2"/><path d="M9.5 2.5h5"/>'),
  moon: sym('<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/>'),
  bt: sym('<path d="M7 7l10 10-5 4V3l5 4L7 17"/>'),
  mic: sym('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
  sliders: sym('<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>'),
  laptop: sym('<rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2 19h20"/>'),
  chev: '<svg class="chev" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 1.5 6.5 7l-5 5.5"/></svg>',
  open: sym('<path d="M8 5v14l11-7z"/>'),
  move: sym('<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>'),
  hide: sym('<path d="M3 3l18 18"/><path d="M10.6 6.1A10 10 0 0 1 12 6c5 0 9 6 9 6a17 17 0 0 1-2.6 3.2M6.6 6.6C4.3 8.2 3 12 3 12s4 6 9 6a9 9 0 0 0 4.4-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
  trash: sym('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
};

/* ── apps ──────────────────────────────────────────────────────────────────
   On a laptop there are no installed TV apps, so these stand in, drawn as tvOS icons with Simple
   Icons (CC0) marks in ./brands, and opening one opens its website. `wordmark` is the app's long
   logo in ./brands, shown white as the header when the app is focused (see brands/NOTICE.md).
   On a TV the list and the art are the apps' own. */
const WEB_APPS = [
  { id: "netflix", name: "Netflix", bg: "#000000", fg: "#e50914", icon: "netflix", wordmark: "netflix-wordmark", url: "https://www.netflix.com/browse", recent: 2 },
  { id: "youtube", name: "YouTube", bg: "#ffffff", fg: "#ff0000", icon: "youtube", wordmark: "youtube-wordmark", url: "https://www.youtube.com/", recent: 26 },
  { id: "primevideo", name: "Prime Video", bg: "#00050d", fg: "#1aa8f0", icon: "primevideo", wide: true, wordmark: "primevideo-wordmark", url: "https://www.primevideo.com/", recent: 50 },
  { id: "disney", name: "Disney+", bg: "linear-gradient(160deg,#1f3fa3,#06123b)", fg: "#ffffff", letter: "Disney+", wordmark: "disney-wordmark", url: "https://www.disneyplus.com/" },
  { id: "max", name: "Max", bg: "linear-gradient(160deg,#002be7,#000d6b)", fg: "#ffffff", icon: "max", wordmark: "max-wordmark", url: "https://play.max.com/" },
  { id: "appletv", name: "Apple TV", bg: "#000000", fg: "#ffffff", icon: "appletv", wordmark: "appletv-wordmark", url: "https://tv.apple.com/" },
  { id: "plex", name: "Plex", bg: "#1f1f1f", fg: "#ebaf00", icon: "plex", wordmark: "plex-wordmark", url: "https://app.plex.tv/", recent: 72 },
  { id: "spotify", name: "Spotify", bg: "#121212", fg: "#1ed760", icon: "spotify", wordmark: "spotify-wordmark", url: "https://open.spotify.com/", recent: 96 },
  { id: "hulu", name: "Hulu", bg: "#1ce783", fg: "#0b0c0f", letter: "hulu", wordmark: "hulu-wordmark", url: "https://www.hulu.com/" },
  { id: "crunchyroll", name: "Crunchyroll", bg: "#f47521", fg: "#ffffff", icon: "crunchyroll", wordmark: "crunchyroll-wordmark", url: "https://www.crunchyroll.com/" },
  { id: "paramountplus", name: "Paramount+", bg: "linear-gradient(160deg,#0064ff,#002a8f)", fg: "#ffffff", icon: "paramountplus", wordmark: "paramountplus-wordmark", url: "https://www.paramountplus.com/" },
  { id: "twitch", name: "Twitch", bg: "#9146ff", fg: "#ffffff", icon: "twitch", wordmark: "twitch-wordmark", url: "https://www.twitch.tv/" },
  { id: "tubi", name: "Tubi", bg: "#7408ff", fg: "#ffff13", icon: "tubi", wordmark: "tubi-wordmark", url: "https://tubitv.com/" },
  { id: "kodi", name: "Kodi", bg: "linear-gradient(160deg,#30c4f2,#0d6f9e)", fg: "#ffffff", icon: "kodi", wordmark: "kodi-wordmark", url: "https://kodi.tv/" },
  { id: "steam", name: "Steam", bg: "linear-gradient(160deg,#2a475e,#171a21)", fg: "#ffffff", icon: "steam", url: "https://store.steampowered.com/" },
  { id: "vlc", name: "VLC", bg: "#ff8800", fg: "#ffffff", icon: "vlcmediaplayer", url: "https://www.videolan.org/vlc/" },
];
const DEMO_INPUTS = [
  { id: "hdmi1", name: "Apple TV 4K", sub: "HDMI 1" },
  { id: "hdmi2", name: "PlayStation 5", sub: "HDMI 2" },
];

/* ── prefs (this screen only; the look and widgets come from the hub) ──── */
const PREFS_KEY = "localhub.tv";
const DEFAULTS = { clock: "12-hour", zone: "This computer’s", homeClock: "Time and date", ttsVoice: "Heart", inputs: true, saver: "5 min", speak: "After voice", help: true };
const DEVICE = NATIVE ? (safeJson(native("status"), {}) || {}) : {};
// On a TV the page is laid out at the WebView's small CSS size (960×540 on a 4K Fire TV); the chat bar, which
// lives outside the 1920×1080 canvas, is scaled the same way as the canvas so it keeps its proportions.
if (NATIVE) document.documentElement.classList.add("native");
let prefs = { ...DEFAULTS, ...(safeJson((() => { try { return localStorage.getItem(PREFS_KEY); } catch { return null; } })(), {}) || {}) };
if (!prefs.voice) prefs.voice = voicePref(); // the Voice row starts from the old read-aloud and voice mode choices
const savePrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage off */ } };

/* ── state ─────────────────────────────────────────────────────────────── */
const COLS = 5;
const S = {
  zone: "grid",        // grid | status | bar
  i: 0,                // focused item
  overlay: null,       // null | cc | settings | modal | launch | saver
  cc: 0,
  set: 0,
  shelfId: null,
  flip: false,
  launched: null,
};
let ITEMS = [];
// The computer's own marks for sites whose page icon isn't theirs (Gmail's page gives Google's G).
const DESK_MARKS = { gmail: "./brands/gmail-color.svg" };
let DESK_OF = new Map(); // a Favorites tile that is one of the computer's favorites -> its id there (desk.mjs)
let FAVS = []; // the Favorites row: apps you picked (tv.favorites), or one tile saying how
let APPS = [];
let INPUTS = [];
let SETTINGS = null;
// The hub's own icon (Settings on the computer); the bundled one when there is no hub.
const HUB_ICON = location.pathname.startsWith("/tv/") ? "/icons/hub.svg" : "./hub.svg";
const HUB = { on: false, name: "LocalHub", owner: "", paired: false, url: "", searching: false };

/* ── the hub's look, applied the way tabs/custom.js applies it ──────────── */
const STYLE_DEFAULT = { theme: "auto", accent: "system", widgetLook: "glass", blur: 20, transparency: 30, radius: 20, shadow: "soft", tabBar: "glass", effect: "none", font: "system", density: "regular" };
const BUILTIN_WALLS = { aurora: "dark", dusk: "dark", graphite: "dark", ocean: "dark", sand: "light", "mono-light": "light", "mono-dark": "dark", noise: "light" };
/* On the TV the hub's gradient wallpapers become photos of the same name: 4K stock photos from Unsplash
   (credits in photos/NOTICE.txt). The plain ones (mono, noise) stay as they are. */
const TV_PHOTOS = { aurora: 1, dusk: 1, graphite: 1, ocean: 1, sand: 1 };
// On a TV the photos are the 1920x1080 copies (photos/saver): its screen is 1920x1080, and a 4K photo held ~33 MB of
// graphics memory on a Fire TV Stick, whose driver crashes when that runs short. A laptop gets the 4K ones.
const wallUrl = (id) => (TV_PHOTOS[id] ? (NATIVE ? `./photos/saver/${id}.jpg` : `./photos/${id}.jpg`) : `./wallpapers/${id}.svg`);
const hexRgb = (h) => { h = h.replace("#", ""); if (h.length === 3) h = h.replace(/./g, (c) => c + c); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };
const lum = (h) => { const [r, g, b] = hexRgb(h).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const gradCss = (g) => {
  const [a, b, c = g.colors[0]] = g.colors;
  return g.mesh
    ? `radial-gradient(at 14% 18%, ${a} 0, transparent 58%), radial-gradient(at 86% 24%, ${b} 0, transparent 56%), radial-gradient(at 52% 100%, ${c} 0, transparent 62%), linear-gradient(${g.angle}deg, ${a}, ${b})`
    : `linear-gradient(${g.angle}deg, ${g.colors.join(", ")})`;
};
function wallFor(s) {
  const id = s?.wallpaper?.current ?? "aurora";
  if (!id || id === "none") return null;
  if (BUILTIN_WALLS[id]) return { image: `url("${wallUrl(id)}")`, tone: TV_PHOTOS[id] ? "photo" : BUILTIN_WALLS[id] };
  const g = (s.wallpaper.custom || []).find((w) => w.id === id);
  if (g) return { image: gradCss(g), tone: g.colors.reduce((t, c) => t + lum(c), 0) / g.colors.length < 0.4 ? "dark" : "light" };
  const u = (s.wallpaper.uploads || []).find((w) => w.id === id);
  if (u && IN_HUB) return { image: `url("/api/hub/wallpapers/${u.file}")`, tone: "" };
  return { image: 'url("./photos/aurora.jpg")', tone: "photo" };
}
function applyLook() {
  const st = { ...STYLE_DEFAULT, ...(SETTINGS?.style || {}) };
  const r = document.documentElement;
  // A TV is a dark room, and tvOS is dark: "auto" means dark here.
  const theme = st.theme === "auto" ? "dark" : st.theme;
  r.setAttribute("data-theme", theme);
  r.style.colorScheme = theme;
  if (st.accent === "system") r.style.removeProperty("--blue"); else r.style.setProperty("--blue", st.accent);
  r.dataset.look = st.widgetLook;
  r.dataset.shadow = st.shadow;
  r.dataset.effect = st.effect;
  r.dataset.font = st.font;
  r.style.setProperty("--hub-blur", `${st.blur}px`);
  r.style.setProperty("--hub-alpha", `${100 - st.transparency}%`);
  r.style.setProperty("--hub-radius", `${st.radius}px`);
  r.style.setProperty("--hub-r", (st.radius / 20).toFixed(2));
  // No live glass anywhere: every blur, mask and blend mode was an extra GPU surface on a Fire TV Stick. The
  // look is flat tinted surfaces over the frozen wallpaper ("lite" in the CSS), on every screen.
  r.classList.add("lite");
  const w = wallFor(SETTINGS);
  const wall = $("#hub-wall");
  if (!w) { delete r.dataset.wall; wall.style.backgroundImage = ""; return; }
  r.dataset.wall = "1";
  wall.style.backgroundImage = w.image;
  bakeGlass();
  sendCover();
  // A photo gets a middle scrim: enough for white names over a bright sky or sand, not so much it goes grey.
  r.style.setProperty("--hub-scrim", w.tone === "photo" ? ".3" : w.tone ? (w.tone === theme ? ".18" : ".55") : ".4");
  if (S.shelfId === "hub") paintShelf(true);
}

async function syncHub() {
  if (!IN_HUB) { applyLook(); return; }
  try {
    // The first time, the request index.html started while the page loaded.
    const early = window.__hubSettings;
    window.__hubSettings = null;
    let r = early ? await early : null;
    if (!r?.ok) r = await fetch("/api/hub/settings", { cache: "no-store" });
    if (!r.ok) throw new Error(String(r.status));
    // The computer's Home favorites too (desk.mjs): the TV's Favorites row starts with the same ones, so the two match.
    const [s, d] = await Promise.all([r.json(), fetch("/api/desk", { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null)]);
    if (d) s.__desk = { apps: (d.apps || []).map((a) => ({ id: a.id, name: a.name, url: a.url || "" })), favorites: d.favorites || [] };
    else if (SETTINGS?.__desk) s.__desk = SETTINGS.__desk;
    takeSettings(s);
    HUB.on = true;
  } catch {
    HUB.on = false;
  }
  HUB.name = window.HUB_CONF?.name || HUB.name;
  document.querySelectorAll('img[src="./hub.svg"]').forEach((n) => { n.src = HUB_ICON; });
  const brand = document.querySelector(".rail-name");
  if (brand) brand.textContent = HUB.name;
  HUB.owner = window.HUB_CONF?.owner || "";
  paintChip();
}
/* What the TV uses from the hub's settings: the look, the wallpaper, its app tiles (tv.apps,
   tv.hidden) and how it scrolls (scroll.tv). */
function takeSettings(next) {
  const look = (s) => JSON.stringify([s?.style, s?.wallpaper, s?.widgets?.tv]);
  const grid = (s) => JSON.stringify([s?.tv?.apps, s?.tv?.hidden, s?.tv?.favorites, s?.scroll?.tv, s?.sites, s?.__desk]);
  const saver = (s) => JSON.stringify(s?.tv?.saver || null);
  const lookChanged = look(next) !== look(SETTINGS);
  const gridChanged = grid(next) !== grid(SETTINGS);
  const saverChanged = SETTINGS && saver(next) !== saver(SETTINGS);
  SETTINGS = next;
  setTimeout(sendKeys, 1500);
  if (saverChanged) saverSettingsChanged();
  if (gridChanged) {
    const keep = S.touched ? ITEMS[S.i]?.id : null;
    loadItems();
    S.i = Math.max(0, ITEMS.findIndex((x) => x.id === keep));
    S.shelfId = null;
    renderGrid();
  }
  if (lookChanged) applyLook(); // repaints the shelf too
  paintHomeWidgets();
  paintWpanel(); // Controls stay drawn, ready to open
}
function paintChip() {
  $("#splashName").textContent = HUB.name;
  const g = $("#gearBtn");
  g.classList.toggle("on", HUB.on);
  g.title = `${HUB.name}: ${HUB.on ? "connected" : "not connected"}`;
}

/* ── the items: LocalHub first, then the apps, the inputs, Settings ────── */

// An installed app gets the same wordmark as its stand-in when the names match ("Disney+", "Apple TV").
const nameKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// Apps whose own banner doesn't do them justice: our picture of their logo for the tile, and its white version.
const TILE_ART = {
  "com.amazon.firetv.youtube.tv": { banner: "./brands/youtubetv-tile.png", edge: "#000000", fit: null, mark: "./brands/youtubetv-mark.png", bg: "#000000" },
};
// A tile zooms to its banner's logo (the TV app measures where it is): a logo with wide empty margins fills its
// tile like the others. The tile is 276x172; a banner is 16:9.
function fitStyle(fit, ar) {
  if (!Array.isArray(fit) || fit.length !== 4) return "";
  const [x0, y0, x1, y1] = fit, bw = Math.max(0.05, x1 - x0), bh = Math.max(0.05, y1 - y0);
  const TA = 276 / 172, BA = ar > 0 ? ar : 9 / 16; // the banner's own shape (height over width): never squished
  const wf = Math.max(1, 1 / (BA * TA), Math.min(2.6, Math.min(0.8 / bw, (0.62 / TA) / (BA * bh)))); // the picture's width, in tile widths
  const hf = wf * BA * TA; // its height, in tile heights
  // Always the whole tile: centred on the logo, but never so far that an edge shows.
  const left = Math.max(100 - wf * 100, Math.min(0, 50 - (x0 + bw / 2) * wf * 100)), top = Math.max(100 - hf * 100, Math.min(0, 50 - (y0 + bh / 2) * hf * 100));
  return `inset:auto;left:${left.toFixed(2)}%;top:${top.toFixed(2)}%;width:${(wf * 100).toFixed(2)}%;height:${(hf * 100).toFixed(2)}%;object-fit:fill`;
}
const wordmarkFor = (name) => WEB_APPS.find((w) => nameKey(w.name) === nameKey(name))?.wordmark || null;

/* Your own websites: the hub's website apps (Home editor, or "Add website" here), opened in the laptop's
   browser on the TV like the built-in ones. Their icons come from the hub; with none, the first letter shows. */
function siteApps() {
  return (Array.isArray(SETTINGS?.sites) ? SETTINGS.sites : []).filter((s) => s && s.url).map((s) => ({
    // A colour of its own from the name, so a site without an icon still reads as its own tile.
    id: s.id, name: s.name || s.url, url: s.url, kind: "site", fg: "#ffffff",
    bg: `linear-gradient(160deg, hsl(${[...String(s.name || s.url)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)} 55% 42%), hsl(${[...String(s.name || s.url)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)} 60% 22%))`,
    letter: String(s.name || "").trim().slice(0, 1).toUpperCase() || "•", siteIcon: `/api/hub/app-icon/${encodeURIComponent(s.id)}`,
  }));
}
function removeSitePress(it) {
  if (S.removeAsk?.id === it.id && Date.now() - S.removeAsk.at < 4000) {
    S.removeAsk = null;
    fetch("/api/hub/settings", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ sites: { remove: [it.id] } }) })
      .then((r) => (r.ok ? syncHub().then(() => toast(`Removed ${it.name}`)) : toast("LocalHub couldn't remove it")), () => toast("LocalHub didn't answer"));
    return;
  }
  S.removeAsk = { id: it.id, at: Date.now() };
  toast(`Press ☰ again to remove ${it.name}`);
}
async function addSite(text) {
  let raw = String(text || "").trim();
  if (!raw) return;
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u;
  try { u = new URL(raw); } catch { return toast("That doesn't look like a web address"); }
  if (!u.hostname.includes(".")) return toast("Type the whole address, like espn.com");
  const base = u.hostname.replace(/^www\./, "").split(".")[0];
  const name = base.charAt(0).toUpperCase() + base.slice(1);
  try {
    const r = await fetch("/api/hub/settings", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ sites: { add: [{ name, url: u.href }] } }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast(j.error || "LocalHub couldn't add it");
    await syncHub();
    const at = ITEMS.findIndex((x) => x.kind === "site" && x.url === u.href);
    if (at >= 0) { S.zone = "grid"; S.i = at; applyFocus(); }
    toast(`Added ${name}`);
  } catch { toast("LocalHub didn't answer"); }
}

function loadItems() {
  if (NATIVE) {
    APPS = safeJson(native("apps") || "[]", []).map((a) => ({
      id: a.id, pkg: a.id, name: a.name, banner: a.banner || null, img: a.icon || null, edge: a.edge || null, mark: a.mark || null, fit: a.fit || null, ar: a.ar || null,
      ...(TILE_ART[a.id] || {}),
      bg: a.color || "#2c2c2e", fg: "#ffffff", recentAt: a.recent || 0, updatedAt: a.updated || 0, wordmark: wordmarkFor(a.name),
    }));
    if (IN_HUB) APPS.push(...Stream.STREAM_APPS.map((a) => ({ ...a, note: Stream.noteFor(a) })), ...siteApps());
    // More apps: the streaming services this TV doesn't have installed, opened in the laptop's Chrome on the TV.
    if (IN_HUB && !PREVIEW) {
      const have = new Set(APPS.map((a) => nameKey(a.name)));
      APPS.push(...WEB_APPS.filter((w) => !["kodi", "vlc", "steam"].includes(w.id) && !have.has(nameKey(w.name)))
        .map((w) => ({ ...w, stream: Stream.engineFor(w) || "chrome", note: Stream.noteFor(w), recentAt: 0 })));
    }
    INPUTS = safeJson(native("inputs") || "[]", []);
    S.inputCount = INPUTS.length;
  } else {
    const now = Date.now();
    const opened = safeJson((() => { try { return localStorage.getItem("localhub.tv.opened"); } catch { return null; } })(), {}) || {};
    APPS = [...WEB_APPS, ...(IN_HUB ? [...Stream.STREAM_APPS, ...siteApps()] : [])].map((a) => ({ ...a, note: Stream.noteFor(a), recentAt: opened[a.id] || (a.recent ? now - a.recent * 3600e3 : 0) }));
    INPUTS = DEMO_INPUTS;
  }
  if (!prefs.inputs) INPUTS = [];
  const q = (S.search || "").toLowerCase();
  ITEMS = q
    ? [...tvApps()] // a search shows only what matches
    : [
      ...tvApps(),
      ...(IN_HUB && !PREVIEW ? [{ id: "add-site", kind: "addsite", name: "Add website" }] : []),
      { id: "settings", kind: "settings", name: "Settings" },
    ];
  S.i = clamp(S.i, 0, ITEMS.length - 1);
  const favIds = Array.isArray(SETTINGS?.tv?.favorites) ? SETTINGS.tv.favorites : [];
  // The computer's favorites first, in its order: the TV's own app of the same name (YouTube, Netflix), or else the website,
  // which opens in the TV's browser. Then the TV's own favorites that the computer doesn't have (Disney+ on the TV only).
  const desk = SETTINGS?.__desk;
  DESK_OF = new Map();
  const fromDesk = IN_HUB && !PREVIEW ? (desk?.favorites || []).map((id) => {
    const a = (desk.apps || []).find((x) => x.id === id);
    if (!a) return null;
    const it = APPS.find((x) => nameKey(x.name) === nameKey(a.name))
      || (/^https?:/.test(a.url) ? { id: `desk:${a.id}`, kind: "site", name: a.name, url: a.url, bg: "#ffffff", fg: "#111215", letter: a.name.slice(0, 1).toUpperCase(), siteIcon: DESK_MARKS[a.id] || `/api/hub/site-icon?url=${encodeURIComponent(a.url)}`, wordmark: wordmarkFor(a.name) } : null);
    if (it) DESK_OF.set(it.id, a.id);
    return it;
  }).filter(Boolean) : [];
  const picked = [...new Set([...fromDesk, ...favIds.map((id) => APPS.find((a) => a.id === id)).filter(Boolean)])];
  // The row: widgets, sort and search first, then your favorites, then the + card (always last).
  FAVS = IN_HUB && !PREVIEW
    ? [{ id: "ctl:sort", kind: "ctl", name: "Sort apps" }, { id: "ctl:search", kind: "ctl", name: "Search" }, ...picked, { id: "favadd", kind: "favadd", name: "Add a favorite" }]
    : picked;
  S.f = clamp(S.f || 0, 0, Math.max(0, FAVS.length - 1));
  if (!FAVS.length && S.zone === "favs") S.zone = "grid";
}
const hasFavs = () => FAVS.length > 0;
const isPicked = (it) => Boolean(it && it.kind !== "ctl" && it.kind !== "favadd");
// Where Home lands in the row: your first favorite, or the + card when there are none.
const favStart = () => Math.max(0, FAVS.findIndex((x) => isPicked(x) || x.kind === "favadd"));
const isFav = (it) => Boolean(it && ((SETTINGS?.tv?.favorites || []).includes(it.id) || DESK_OF.has(it.id)));
// What the remote is on: a Favorites tile or an app tile.
const focused = () => (S.zone === "favs" ? FAVS[S.f] : ITEMS[S.i]);

/* The app tiles. With no order saved in the hub (tv.apps) it's tvOS's: the four you opened last on
   the top row, then the rest A to Z. A saved order puts those first; an app it doesn't name yet (just
   installed, say) follows in the default order. tv.hidden leaves apps out. */
function defaultOrder() {
  const byRecent = [...APPS].sort((a, b) => (b.recentAt || 0) - (a.recentAt || 0) || a.name.localeCompare(b.name));
  const top = byRecent.slice(0, COLS);
  return [...top, ...APPS.filter((a) => !top.includes(a)).sort((a, b) => a.name.localeCompare(b.name))];
}
// What an app is, from its name: watching, live TV and sport, music, games, the web, then the rest.
const APP_TYPES = [/netflix|disney|prime video|hulu|\bmax\b|hbo|apple ?tv|peacock|paramount|crunchyroll|youtube$|plex|tubi|pluto|freevee|vudu|fandango|starz|showtime|hallmark|kodi|jellyfin|emby|kanopy|roku/i, /youtube tv|sling|fubo|directv|philo|espn|fox|nbc|\bcbs|\babc|b1g|news|weather|dazn|nfl|nba|mlb|live|twitch|pbs|cnn/i, /music|spotify|pandora|tidal|deezer|iheart|radio|audible|podcast|soundcloud/i, /game|luna|steam|xbox|playstation|geforce|arcade/i, /browser|silk|chrom|firefox|downloader|photos|files/i];
const appType = (a) => { const i = APP_TYPES.findIndex((r) => r.test(a.name)); return i < 0 ? APP_TYPES.length : i; };
const isFavApp = (a) => (Array.isArray(SETTINGS?.tv?.favorites) ? SETTINGS.tv.favorites.includes(a.id) : 0) ? 1 : 0;
function tvApps() {
  const order = Array.isArray(SETTINGS?.tv?.apps) ? SETTINGS.tv.apps : [];
  const hidden = new Set(Array.isArray(SETTINGS?.tv?.hidden) ? SETTINGS.tv.hidden : []);
  const base = defaultOrder();
  const mode = sortMode(), az = (a, b) => a.name.localeCompare(b.name), by = (v) => (a, b) => v(b) - v(a) || az(a, b);
  const listed = mode === "custom" ? order.map((id) => APPS.find((a) => a.id === id)).filter(Boolean) : [];
  let list = mode === "az" ? [...APPS].sort(az) : mode === "za" ? [...APPS].sort((a, b) => az(b, a))
    : mode === "most" ? [...APPS].sort(by((a) => prefs.opens?.[a.id] || 0)) : mode === "new" ? [...APPS].sort(by((a) => a.updatedAt || 0))
    : mode === "type" ? [...APPS].sort((a, b) => appType(a) - appType(b) || az(a, b)) : mode === "fav" ? [...base].sort((a, b) => isFavApp(b) - isFavApp(a))
    : [...listed, ...base.filter((a) => !listed.includes(a))];
  list = list.filter((a) => !hidden.has(a.id));
  // Search (the row's search button): only the apps whose name has what was typed.
  const q = (S.search || "").toLowerCase();
  return q ? list.filter((a) => a.name.toLowerCase().includes(q)) : list;
}

function iconHTML(it) {
  if (it.kind === "hub") return `<div class="icon hub"><img src="${HUB_ICON}" alt=""></div>`;
  if (it.kind === "favadd") return `<div class="icon favadd"><i class="fill"></i>${SYM.plus}</div>`;
  if (it.kind === "ctl") {
    const k = it.id.slice(4);
    // A real search box: it holds what you type (its value is set after drawing, so typing never redraws it).
    if (k === "search") return `<div class="icon ctl search"><i class="fill"></i>${SYM.search}<input class="sb" type="text" placeholder="Search apps" autocomplete="off" spellcheck="false" tabindex="-1" aria-label="Search apps"></div>`;
    return `<div class="icon ctl"><i class="fill"></i>${k === "widgets" ? SYM.widgets : SYM.sliders}</div>`;
  }
  if (it.kind === "settings") return `<div class="icon" style="--a-bg:linear-gradient(160deg,#8e8e93,#3a3a3c);--a-fg:#fff">${SYM.gear}</div>`;
  if (it.kind === "addsite") return `<div class="icon add" style="--a-bg:#1f2129;--a-fg:#fff"><i class="fill"></i>${SYM.plus}</div>`;
  if (it.kind === "site") return `<div class="icon" style="--a-bg:${it.bg};--a-fg:${it.fg}"><i class="fill"></i><b class="letter">${esc(it.letter)}</b><img class="square site" src="${esc(it.siteIcon)}" alt="" decoding="async" onerror="this.remove()"></div>`;
  if (it.kind === "input") return `<div class="icon" style="--a-bg:linear-gradient(160deg,#2c2c2e,#0b0b0d);--a-fg:#fff">${SYM.input}<span class="sub">${esc(it.sub || "HDMI")}</span></div>`;
  const colors = `--a-bg:${it.bg};--a-fg:${it.fg}`;
  const fill = '<i class="fill"></i>';
  // A banner that won't load (an app can hand Android an empty one) falls back to its icon, or its colour.
  const fallback = it.img ? `this.onerror=null;this.className='square';this.src='${esc(it.img)}'` : "this.remove()";
  // The banner fills its tile (a 16:9 one loses a sliver at its sides), so no strip shows above or below it.
  if (it.banner) return `<div class="icon" style="--a-bg:${it.edge || it.bg};--a-fg:${it.fg}"><i class="fill flat"></i><img class="banner" src="${esc(it.banner)}" alt="" decoding="async"${it.fit ? ` style="${fitStyle(it.fit, it.ar)}"` : ""} onerror="${fallback}"></div>`;
  if (it.img) return `<div class="icon" style="${colors}">${fill}<img class="square" src="${esc(it.img)}" alt="" decoding="async"></div>`;
  if (it.icon) return `<div class="icon" style="${colors}">${fill}<i class="glyph${it.wide ? " wide" : ""}" style="--glyph:url('./brands/${it.icon}.svg')"></i>${it.note ? `<span class="sub">${esc(it.note)}</span>` : ""}</div>`;
  return `<div class="icon" style="${colors}">${fill}<b class="letter"${it.letter && it.letter.length > 4 ? ' style="font-size:58px"' : ""}>${esc(it.letter || it.name.slice(0, 1))}</b></div>`;
}

// Tiles are kept and only reordered when the list changes (coming back from an app moves it to the front):
// rebuilding them all reloaded every picture, and the row popped in tile by tile.
function renderGrid() {
  const grid = $("#grid");
  const old = new Map();
  grid.querySelectorAll(".app").forEach((n) => old.set(n.dataset.k, n));
  const nodes = ITEMS.map((it, i) => {
    const k = `${it.kind || "app"}:${it.id}`;
    const html = `${iconHTML(it)}<span class="name">${esc(it.name)}</span>`;
    let n = old.get(k);
    if (!n || n._html !== html) {
      n = document.createElement("div");
      n.className = "app";
      n.dataset.k = k;
      n.innerHTML = html;
      n._html = html;
    }
    old.delete(k);
    n.dataset.i = String(i);
    return n;
  });
  const same = nodes.length === grid.children.length && nodes.every((n, i) => grid.children[i] === n);
  if (!same) grid.replaceChildren(...nodes);
  renderFavs();
  applyFocus(true);
  warmTiles();
}
// While the opening still covers the screen, step the page through every row once, so the TV draws each row's
// tiles now rather than on the first scroll down (that first pass stalled up to 400 ms on a Fire TV Stick).
const FAVS_H = 176; // the Favorites row's height (--favs-h)
function renderFavs() {
  const box = $("#favs"), track = $("#favTrack");
  const head = $("#favsHead");
  if (!head.firstElementChild) head.innerHTML = `${SYM.star}<span>Favorites</span>`;
  const html = FAVS.map((it, f) => `<div class="app fav${it.kind === "ctl" ? ` ctl ${it.id.slice(4)}` : ""}" data-f="${f}">${iconHTML(it)}<span class="name">${esc(it.name)}</span></div>`).join("");
  if (track._html !== html) { track.innerHTML = html; track._html = html; track._boxes = null; }
  const sb = track.querySelector(".sb");
  if (sb && document.activeElement !== sb && sb.value !== (S.search || "")) sb.value = S.search || "";
  if (box.hidden === hasFavs()) { box.hidden = !hasFavs(); $("#page").classList.toggle("has-favs", hasFavs()); }
}
// The row slides so the focused favorite is always on screen, five at a time like the grid.
// Where a tile of the row is, in screen pixels (1920 wide): its left edge in the strip and its width.
// Measured once per row (renderFavs clears it): measuring on every move forced a layout pass, ~100 ms when the
// sidebar closed into Settings.
function favBox(f) {
  const track = $("#favTrack");
  if (!track._boxes) {
    const k = $("#stage").getBoundingClientRect().width / 1920 || 1;
    const t = track.getBoundingClientRect();
    track._boxes = [...track.querySelectorAll(".fav")].map((n) => { const r = n.getBoundingClientRect(); return { l: (r.left - t.left) / k, w: r.width / k }; });
  }
  return track._boxes[f] || null;
}
const FAV_VIEW = 1920 - 212 - 90; // the strip's visible width
function slideFavs() {
  const b = favBox(S.f);
  if (!b) return;
  let x = S.favX || 0;
  if (b.l - x < 0) x = b.l;
  else if (b.l + b.w - x > FAV_VIEW) x = b.l + b.w - FAV_VIEW;
  S.favX = Math.max(0, x);
  $("#favTrack").style.transform = S.favX ? `translateX(${-S.favX}px)` : "";
}
// Down from the row: the app under the tile you're on. Up from the apps: the row's tile over that column.
function gridColUnderFav(f) {
  const b = favBox(f);
  return b ? clamp(Math.floor((b.l + b.w / 2 - (S.favX || 0)) / 320), 0, COLS - 1) : 0;
}
function favOverCol(col) {
  const x = col * 320 + 138 + (S.favX || 0);
  let best = 0, d = Infinity;
  FAVS.forEach((_, f) => { const b = favBox(f); if (b && Math.abs(b.l + b.w / 2 - x) < d) { d = Math.abs(b.l + b.w / 2 - x); best = f; } });
  return best;
}

async function walkRows() {
  const page = $("#page");
  // The first few rows only: with 40-odd apps, drawing every row took ~3 s of every start. Further down, rows draw as you go.
  const rows = Math.min(5, Math.ceil(ITEMS.length / COLS) + (hasFavs() ? 1 : 0));
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  page.style.transition = "none";
  // Two rows a step: the screen shows about two and a half, and the TV also draws a margin around what it shows.
  for (let row = 1; row < rows; row += 2) {
    if (document.body.classList.contains("booted")) break;
    page.style.transform = `translateY(${-(624 + row * 236 - 400)}px)`;
    await frame();
  }
  window.__boot.rows = Math.round(performance.now());
  // Settings too, later: its first opening otherwise drew a whole screen at 4K (100-480 ms frames).
  if (!document.body.classList.contains("booted")) {
    // The header's wordmarks are baked after the home screen is up (in the background), not before it.
    setTimeout(() => [...new Set(ITEMS.map((x) => x.wordmark).filter(Boolean))].reduce((p, w) => p.then(() => bakeMark(w)), Promise.resolve()), 3000);
    // And your favorites' white logos decoded ahead, so the first move along the row doesn't stop to decode one (~150 ms).
    setTimeout(() => FAVS.filter((x) => x.mark).reduce((p, x) => p.then(() => { const i = new Image(); i.src = x.mark; return i.decode().catch(() => {}); }), Promise.resolve()), 2500);
    // Once Home is up and left alone for a moment: drawn before it, this kept the opening up for seconds.
    setTimeout(() => { if (!S.overlay && S.view === "home") renderSettings(); }, 6000); // Settings stays drawn, a hair above invisible (styles.css), from here on
  }
  applyFocus(true);
}
// Decode every tile's image once, a moment after the grid is drawn, so the first scroll down doesn't decode
// them while the rows come into view (~140 ms of decoding on a Fire TV Stick, measured). One at a time, idle.
async function warmTiles() {
  const imgs = [...document.querySelectorAll("#grid img")];
  await wait(1200);
  for (const img of imgs) {
    if (!img.isConnected) return;
    try { await img.decode(); } catch { /* broken image: skipped as before */ }
  }
}

/* ── focus: the tvOS lift, tilt and glare ──────────────────────────────── */

function applyFocus(instant) {
  document.querySelectorAll(".app.is-focused").forEach((n) => n.classList.remove("is-focused"));
  $("#gearBtn").classList.toggle("focus", S.zone === "status" && !S.overlay);
  if (S.zone === "grid" && !S.overlay) $(`.app[data-i="${S.i}"]`)?.classList.add("is-focused");
  if (S.zone === "favs" && !S.overlay) { $(`.fav[data-f="${S.f}"]`)?.classList.add("is-focused"); slideFavs(); }

  // With Favorites at the top, every app row is in the grid part of the screen, under the Favorites section.
  const fav = hasFavs();
  const gRow = Math.floor(S.i / COLS);
  const row = S.zone === "favs" || S.zone === "player" ? 0 : gRow + (fav ? 1 : 0);
  const inGrid = S.zone === "grid" && row > 0;
  const grid = inGrid || (S.zone === "bar" && !atTop());
  // Light glass: the body class would make a Fire TV Stick recompute style for every tile (30-50 ms, measured),
  // so only the shelf fades, set on that one element (~1 ms), and the other tiles aren't dimmed.
  if (document.documentElement.classList.contains("lite")) {
    document.body.classList.remove("in-grid");
    const shelf = $(".shelf");
    if (shelf && (shelf.style.opacity === "0") !== grid) shelf.style.opacity = grid ? "0" : "";
    // The clock rides over the Top Shelf; in the rows it would sit on the top tiles, so it steps aside.
    const when = $(".when");
    if (when && (when.style.opacity === "0") !== grid) when.style.opacity = grid ? "0" : "";
    const hw = $("#homeW");
    if (hw && (hw.style.opacity === "0") !== grid) hw.style.opacity = grid ? "0" : "";
  } else document.body.classList.toggle("in-grid", grid);
  // Row 0 sits on the Top Shelf. Further down, in one long scroll (the default, like tvOS) the
  // focused row rides about a third of the way up; in pages the rows move three at a time.
  const paged = SETTINGS?.scroll?.tv === "pages";
  const gridTop = 666 + (fav ? FAVS_H : 0);
  const first = fav ? Math.floor(gRow / 3) * 3 : 1 + Math.floor((gRow - 1) / 3) * 3;
  const y = !inGrid ? 0 : paged ? -(gridTop + first * 236 - 190) : -(gridTop + gRow * 236 - 400);
  // A page shows its own rows: the ones before it leave with it instead of hanging under the clock.
  document.querySelectorAll(".app").forEach((n) => {
    const gone = paged && inGrid && (n.dataset.f !== undefined || Math.floor(Number(n.dataset.i) / COLS) < first);
    if ((n.style.opacity === "0") !== gone) { n.style.transition = "opacity .45s"; n.style.opacity = gone ? "0" : ""; }
  });
  const page = $("#page");
  if (instant) page.style.transition = "none";
  page.style.transform = `translateY(${y}px)`;
  if (instant) requestAnimationFrame(() => { page.style.transition = ""; });
  if ((S.zone === "grid" || S.zone === "favs" || S.zone === "player") && row === 0) paintShelf();
  snapshotSoon();
}
// Home's cover is a picture of this home screen (the TV app takes it): resting on the Favorites row for a few seconds,
// at most every 45 s, it's taken again, so pressing Home shows the home screen at once instead of a wallpaper.
function snapshotSoon() {
  if (!NATIVE) return;
  clearTimeout(snapshotSoon.t);
  if (S.zone !== "favs" || S.overlay || S.view !== "home" || document.hidden) return;
  snapshotSoon.t = setTimeout(() => {
    if (S.zone !== "favs" || S.overlay || S.view !== "home" || document.hidden || Date.now() - (snapshotSoon.at || 0) < 45_000) return;
    snapshotSoon.at = Date.now();
    native("snapshotHome");
  }, 3500);
}
const atTop = () => S.zone === "favs" || (!hasFavs() && Math.floor(S.i / COLS) === 0);

function tilt(dx, dy) {
  const icon = $(`.app[data-i="${S.i}"] .icon`);
  if (!icon) return;
  icon.style.setProperty("--ry", `${dx * 7}deg`);
  icon.style.setProperty("--rx", `${-dy * 7}deg`);
  icon.style.setProperty("--gx", `${dx * 25}%`);
  icon.style.setProperty("--gy", `${-30 + dy * 25}%`);
  clearTimeout(tilt.t);
  tilt.t = setTimeout(() => {
    icon.style.setProperty("--ry", "0deg");
    icon.style.setProperty("--rx", "0deg");
    icon.style.setProperty("--gx", "0%");
    icon.style.setProperty("--gy", "-30%");
  }, 260);
}

function move(dx, dy) {
  if (S.zone === "status") {
    if (dy > 0) { S.zone = "grid"; return applyFocus(); }
    return;
  }
  if (S.zone === "bar") {
    if (dy < 0) { leaveBar(); S.zone = "grid"; return applyFocus(); }
    return;
  }
  // The player at the top right: Up from the row of buttons, Down back to it.
  if (S.zone === "player") {
    const out = () => { S.zone = "favs"; S.f = clamp(S.lastF ?? favStart(), 0, FAVS.length - 1); paintHomeWidgets(); applyFocus(); };
    const all = wgStops(), cur = all.find((x) => x.key === S.mp) || all[0];
    if (!cur) return out();
    // On the timeline, left and right go back and forward in the song.
    if (dx && cur.key.endsWith("|seek")) return mediaSkip(dx * 10);
    const to = wgNext(all, cur, dx, dy);
    if (!to) { if (dy > 0 || dx < 0) out(); return; }
    S.mp = to.key;
    return paintHomeWidgets();
  }
  if (S.zone === "favs") {
    if (dx) {
      const next = S.f + dx;
      if (next >= 0 && next < FAVS.length) { S.f = next; S.lastF = next; }
      else if (dx < 0) return openRail();
      else return tilt(dx * 1.6, 0);
    }
    const stops = dy < 0 ? wgStops() : [];
    if (dy < 0 && !stops.length) return tilt(0, -1.6);
    if (dy < 0) { S.lastF = S.f; S.zone = "player"; S.mp = stops.reduce((a, x) => (x.r.bottom > a.r.bottom + 4 || (Math.abs(x.r.bottom - a.r.bottom) <= 4 && x.r.left < a.r.left) ? x : a)).key; applyFocus(); return paintHomeWidgets(); }
    if (dy > 0) { S.zone = "grid"; S.i = clamp(S.lastI ?? gridColUnderFav(S.f), 0, Math.min(COLS, ITEMS.length) - 1); }
    applyFocus();
    return tilt(dx, dy);
  }
  const n = ITEMS.length;
  const row = Math.floor(S.i / COLS);
  const lastRow = Math.floor((n - 1) / COLS);
  if (dx) {
    const next = S.i + dx;
    if (next >= 0 && next < n && Math.floor(next / COLS) === row) { S.i = next; if (row === 0) S.lastI = next; }
    else if (dx < 0) return openRail();
    else return tilt(dx * 1.6, 0); // the edge: lean into it, like tvOS
  }
  if (dy < 0) {
    if (row === 0 && hasFavs()) { S.zone = "favs"; S.lastI = S.i; S.f = clamp(S.lastF ?? favOverCol(S.i % COLS), 0, FAVS.length - 1); applyFocus(); return tilt(0, -1); }
    if (row === 0) return tilt(0, -1.6);
    S.i -= COLS;
  }
  if (dy > 0) {
    if (row === lastRow) return tilt(0, 1.6);
    S.i = Math.min(S.i + COLS, n - 1);
  }
  applyFocus();
  tilt(dx, dy);
}

/* ── the Top Shelf ─────────────────────────────────────────────────────── */

const WIDGET_SHELF = { id: "widgets", kind: "hub", name: "" };
function paintShelf(force) {
  // In Light glass the header waits until focus rests, so holding an arrow doesn't redraw it for every tile passed.
  if (!force && document.documentElement.classList.contains("lite")) {
    clearTimeout(paintShelf.t);
    paintShelf.t = setTimeout(() => paintShelf(true), 140);
    return;
  }
  // On a widget nothing is named: the last tile passed on the way up isn't what's focused.
  const it = S.zone === "player" ? WIDGET_SHELF : S.zone === "favs" ? FAVS[S.f] : ITEMS[S.i];
  if (!it || (!force && it.id === S.shelfId)) return;
  S.shelfId = it.id;
  document.body.classList.toggle("shelf-hub", it.kind === "hub");
  const on = $(S.flip ? "#shelfA" : "#shelfB");
  const off = $(S.flip ? "#shelfB" : "#shelfA");
  S.flip = !S.flip;

  if (it.kind === "hub") {
    on.innerHTML = ""; // the hub's own wallpaper shows through
  } else if (it.banner) {
    on.innerHTML = `<div class="bg blur" style="background-image:url('${esc(it.banner)}')"></div><div class="poster" style="background-image:url('${esc(it.banner)}')"></div>`;
  } else if (it.kind === "app") {
    on.innerHTML = "";
  } else {
    const tone = it.bg && !String(it.bg).includes("gradient") ? it.bg : null;
    const fg = it.fg || "#fff";
    const glow = tone && tone !== "#000000" && tone !== "#ffffff" ? tone : fg;
    on.innerHTML = `<div class="bg" style="background:radial-gradient(70% 90% at 78% 30%, ${hexA(glow, 0.6)}, transparent 62%), radial-gradient(60% 70% at 10% 100%, ${hexA(glow, 0.22)}, transparent 70%), rgba(5,6,10,.5)"></div>${
      it.icon ? `<i class="glyph${it.wide ? " wide" : ""}" style="--glyph:url('./brands/${it.icon}.svg');color:${fg === "#ffffff" ? "#fff" : fg}"></i>` : ""}`;
  }
  on.classList.add("on");
  off.classList.remove("on");

  const body = $("#shelfBody");
  body.innerHTML = it.kind === "hub" ? hubShelfHTML() : appShelfHTML(it);
  body.classList.remove("swap");
  void body.offsetWidth;
  body.classList.add("swap");
}

function hexA(c, a) {
  if (!/^#[0-9a-f]{3,8}$/i.test(c)) return `rgba(10,132,255,${a})`;
  const [r, g, b] = hexRgb(c).map((v) => Math.round(v * 255));
  return `rgba(${r},${g},${b},${a})`;
}

/* Wordmarks drawn once, in white, into a picture: as a CSS mask the stick redrew the logo through a mask layer
   each time the header changed (~100 ms of GPU work for YouTube's); a picture it draws in a few. */
const MARKS = new Map(); // name -> data: URL once baked, null while baking or if it failed
async function bakeMark(name) {
  if (MARKS.has(name)) return MARKS.get(name);
  MARKS.set(name, null);
  try {
    const svg = await (await fetch(`./brands/${name}.svg`)).text();
    const vb = /viewBox="([^"]+)"/.exec(svg)?.[1].trim().split(/[\s,]+/).map(Number);
    if (!vb || !(vb[2] > 0) || !(vb[3] > 0)) return null;
    const W = 680, H = 200; // .banner-mark's box: contained, at its bottom left
    const k = Math.min(W / vb[2], H / vb[3]);
    const w = Math.round(vb[2] * k), h = Math.round(vb[3] * k);
    const img = new Image();
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.replace("<svg ", `<svg width="${w}" height="${h}" preserveAspectRatio="none" `));
    await img.decode();
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0, w, h);
    g.globalCompositeOperation = "source-in";
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
    const url = c.toDataURL("image/png");
    MARKS.set(name, url);
    return url;
  } catch { return null; }
}

/* The header is the app's banner in white, like tvOS: its own wordmark where we have one
   (./brands/<id>-wordmark.svg), and otherwise its name set large in its place. No icon, no caption. */
function appShelfHTML(it) {
  const baked = it.wordmark && MARKS.get(it.wordmark);
  if (it.wordmark && !MARKS.has(it.wordmark)) bakeMark(it.wordmark).then((url) => { if (url && S.shelfId === it.id) paintShelf(true); });
  // The app's logo in white: our own wordmark, or the one the TV app cut out of its banner; its name if neither.
  const mark = baked
    ? `<span class="banner-mark"><img src="${baked}" alt=""></span>`
    : it.mark && !it.wordmark
      ? `<span class="banner-mark"><img class="cut" src="${esc(it.mark)}" alt=""></span>`
    : it.wordmark
      ? `<span class="banner-mark"><i style="--glyph:url('./brands/${esc(it.wordmark)}.svg')"></i></span>`
      : `<h1 class="banner-text" style="font-size:${Math.max(62, Math.min(150, Math.round(1230 / Math.max(1, it.name.length))))}px">${esc(it.name)}</h1>`;
  return `<div class="shelf-title" aria-label="${esc(it.name)}">${mark}</div>`;
}

/* The LocalHub tile: a greeting and the widgets picked for the TV in the hub's Home editor. */
const ZONES = () => (window.HUB_CONF?.worldClock?.length ? window.HUB_CONF.worldClock : [["New York", "America/New_York"], ["London", "Europe/London"]]);
const zoneTime = (tz) => { try { return new Date().toLocaleTimeString(undefined, { timeZone: tz, hour: "numeric", minute: "2-digit" }); } catch { return "–"; } };
const WIDGETS = {
  clock: { label: "Clock & date", tint: "var(--blue)", render() {
    const t = clockParts(Clock.now());
    return `<div class="w-clock"><div class="v">${t.hm}${t.ap ? `<small>${t.ap}</small>` : ""}</div><div class="d">${esc(Clock.now().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }))}</div></div>`;
  } },
  date: { label: "Date", tint: "var(--red)", render() {
    const n = Clock.now();
    return `<div class="w-date"><div class="wd">${esc(n.toLocaleDateString(undefined, { weekday: "long" }))}</div><div class="n">${n.getDate()}</div><div class="m">${esc(n.toLocaleDateString(undefined, { month: "long", year: "numeric" }))}</div></div>`;
  } },
  "world-clock": { label: "World clock", tint: "var(--orange)", render() {
    return `<div class="w-list">${ZONES().slice(0, 3).map(([n, tz]) => `<div class="w-row"><span class="t">${esc(n)}</span><span class="v">${esc(zoneTime(tz))}</span></div>`).join("")}</div>`;
  } },
  weather: { label: "Weather", tint: "var(--blue)", render(size = "m") {
    if (!WX.body) { loadWeather(); return `<div class="w-empty">${WX.err ? "Weather isn’t available right now" : "Finding the weather…"}</div>`; }
    return wxCard(WX.body, size);
  } },
  recent: { label: "Recently opened", tint: "var(--green)", wide: true, render() {
    const list = [...APPS].filter((a) => a.recentAt).sort((a, b) => b.recentAt - a.recentAt).slice(0, 3);
    if (!list.length) return `<div class="w-empty">Apps you open here show up in this card.</div>`;
    return `<div class="w-list">${list.map((a) => `<div class="w-row"><span class="mini" style="--a-bg:${a.bg};--a-fg:${a.fg}">${miniArt(a)}</span><span class="t">${esc(a.name)}</span><span class="s">${esc(ago(a.recentAt))}</span></div>`).join("")}</div>`;
  } },
};
// ── Weather card: one design for LocalHub's Home and the TV (same code in tabs/home.js and tv/ui/app.js). ──
// Sizes: s = now; m = now and the hours ahead; l = now, the hours ahead and the coming days. Sized in em, so each
// place sets one font-size on .wxw and the whole card scales with it.
const WXI = {
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  cloud: '<path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 11.6 3.5 3.5 0 0 0 7 18.5z"/>',
  part: '<path d="M8.5 3.5v1.2M3.6 8.6h1.2M5 5.1l.9.9M12.2 5.1l-.9.9"/><path d="M5.6 11.2a3.6 3.6 0 0 1 6.5-2.6"/><path d="M9 20h8.5a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 8.6 13.9 3 3 0 0 0 9 20z"/>',
  partNight: '<path d="M11.5 8.2A4 4 0 0 1 6 3.3a4.5 4.5 0 1 0 5.5 4.9z"/><path d="M9 20h8.5a3.5 3.5 0 0 0 .5-6.96A5 5 0 0 0 8.6 13.9 3 3 0 0 0 9 20z"/>',
  hi: '<path d="M7 14.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 7.6 3.5 3.5 0 0 0 7 14.5z"/>',
  fog: '<path d="M4 9h16M3 13h18M5 17h14"/>',
}
function wxSvg(code, day = true) {
  const c = Number(code)
  const d = c === 0 || c === 1 ? (day ? WXI.sun : WXI.moon)
    : c === 2 ? (day ? WXI.part : WXI.partNight)
      : c === 45 || c === 48 ? WXI.fog
        : c >= 95 ? WXI.hi + '<path d="M12.5 15.5 10.5 19h3l-2 3"/>'
          : (c >= 71 && c <= 77) || c === 85 || c === 86 ? WXI.hi + '<path d="M8 18.5h.01M12 20.5h.01M16 18.5h.01"/>'
            : c >= 51 ? WXI.hi + '<path d="M8.5 17.5 7.5 20M12.5 17.5l-1 2.5M16.5 17.5l-1 2.5"/>'
              : WXI.cloud
  return `<svg class="wxw-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
}
function wxCard(w, size) {
  const e = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])
  const deg = n => `${e(n)}°`
  const rain = p => (p >= 20 ? `<span class="wxw-rain">${e(p)}%</span>` : '')
  const head = `<div class="wxw-head"><div class="wxw-now">${wxSvg(w.now.code, w.now.day)}<span class="wxw-temp">${deg(w.now.temp)}</span></div>`
    + `<div class="wxw-meta"><span class="wxw-cond">${e(w.now.text)}</span><span class="wxw-hl">H ${deg(w.high)}  L ${deg(w.low)}</span>`
    + (size === 's' ? '' : `<span class="wxw-place">${e(w.place)}${Number.isFinite(w.now.feels) ? ` · Feels ${deg(w.now.feels)}` : ''}</span>`) + '</div></div>'
  if (size === 's') return `<div class="wxw wxw-s">${head}</div>`
  const hourName = (t, k) => (k === 0 ? 'Now' : new Date(t).toLocaleTimeString([], { hour: 'numeric' }).replace(/\s/g, '').toLowerCase())
  const hours = `<div class="wxw-hours">${(w.hours || []).slice(0, 6).map((h, k) => `<div class="wxw-h"><span class="wxw-ht">${e(hourName(h.time, k))}</span>${wxSvg(h.code, h.day)}<span class="wxw-hv">${deg(h.temp)}</span>${rain(h.rain)}</div>`).join('')}</div>`
  if (size !== 'l') return `<div class="wxw wxw-m">${head}${hours}</div>`
  const days = (w.days || []).slice(0, 5)
  const lo = Math.min(...days.map(d => d.low)), hi = Math.max(...days.map(d => d.high)), span = Math.max(1, hi - lo)
  const dayName = (d, i) => (i === 0 ? 'Today' : new Date(d.date + 'T12:00').toLocaleDateString([], { weekday: 'short' }))
  const rows = days.map((d, i) => `<div class="wxw-d"><span class="wxw-dn">${e(dayName(d, i))}</span>${wxSvg(d.code, true)}<span class="wxw-dr">${rain(d.rain)}</span><span class="wxw-dl">${deg(d.low)}</span><span class="wxw-bar"><i style="left:${((d.low - lo) / span) * 100}%;right:${100 - ((d.high - lo) / span) * 100}%"></i></span><span class="wxw-dh">${deg(d.high)}</span></div>`).join('')
  return `<div class="wxw wxw-l">${head}${hours}<div class="wxw-days">${rows}</div></div>`
}
// Weather where the laptop is (the hub's /api/tv/weather), kept 15 minutes.
const WX = { body: null, at: 0, busy: false, err: null };
function loadWeather() {
  if (!IN_HUB || WX.busy || Date.now() - WX.at < 15 * 60_000) return;
  WX.busy = true;
  fetch("/api/tv/weather", { cache: "no-store" }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((b) => { WX.body = b; WX.err = null; }).catch((e) => { WX.err = e; })
    .finally(() => { WX.at = Date.now(); WX.busy = false; if (S.overlay === "saver") paintSaverHud(); if (S.overlay === "wpanel") paintWpanel(); paintHomeWidgets(); });
}
const LABELS = { "next-event": "Next event", "claude-usage": "Claude usage", tokens: "Tokens", today: "Today", coolify: "Coolify", services: "Services", "server-health": "Server", drives: "Drives", "stripe-balance": "Stripe", icloud: "iCloud" };

function tvWidgets() {
  const layout = SETTINGS?.widgets?.tv?.length ? SETTINGS.widgets.tv : [{ id: "clock" }, { id: "date" }, { id: "world-clock" }];
  return layout.filter((w) => w.id !== "app").map((w) => w.id);
}
function widgetCard(id, size) {
  const def = WIDGETS[id];
  if (!def) return `<div class="w card"><div class="w-label"><i class="dot"></i>${esc(LABELS[id] || id)}</div><div class="w-body"><div class="w-empty">Shown on LocalHub. TV support is coming.</div></div></div>`;
  const mark = id === "weather" ? sym('<path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 11.6 3.5 3.5 0 0 0 7 18.5z"/>', 2) : id === "recent" ? sym('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', 2) : "";
  return `<div class="w card${def.wide ? " wide" : ""}${size ? ` sz-${size}` : ""}"><div class="w-label">${mark || `<i class="dot" style="--c:${def.tint}"></i>`}${esc(def.label)}</div><div class="w-body">${def.render(size)}</div></div>`;
}
function hubShelfHTML() {
  const h = Clock.now().getHours();
  const part = h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  const first = (HUB.owner || "").split(/\s+/)[0];
  // Nothing picked yet: nothing is named.
  return `<div class="shelf-title" aria-label="${esc(HUB.name)}"></div>`;
}

function miniArt(a) {
  if (a.img) return `<img src="${esc(a.img)}" alt="">`;
  if (a.icon) return `<i class="glyph" style="--glyph:url('./brands/${a.icon}.svg')"></i>`;
  return `<b style="font:800 18px var(--display);color:${a.fg}">${esc((a.letter || a.name).slice(0, 1))}</b>`;
}
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/* ── the assistant bar: the hub's own tabs/chat.js ─────────────────────── */
const chatHost = () => document.getElementById("hub-chat");
const chatInput = () => chatHost()?.shadowRoot?.querySelector(".bta");
function focusBar() {
  S.zone = "bar";
  applyFocus();
  const ta = chatInput();
  if (ta) { ta.focus(); native("setTyping", true); }
}
function leaveBar() {
  chatInput()?.blur();
  native("setTyping", false);
}

/* ── opening things ────────────────────────────────────────────────────── */

function activate() {
  if (PREVIEW) return;
  if (S.zone === "status") return openCC();
  if (S.zone === "bar") return HUB.on ? focusBar() : openPairing();
  const it = focused();
  if (!it) return;
  if (it.id === "ctl:widgets") return openWidgets();
  if (it.id === "ctl:sort") return openSortMenu();
  if (it.id === "ctl:search") return openSearch();
  if (it.kind === "favadd") return startFavSelect();
  // Picking a favorite (the + card): this app joins the row (or stays, if it's there), and apps open as usual again.
  if (S.favSelect && S.zone === "grid") return pickFavorite(it);
  if (it.kind === "hub") return openHubApp();
  if (it.kind === "settings") return openSettings();
  if (it.kind === "addsite") return openModal("Add a website", "Its address, like espn.com or max.com. It opens in the laptop's browser.", "", addSite);
  if (nativeWeb(it)) return openInStream(it);
  if (it.kind === "site") return Stream.engineFor(it) ? openInStream(it) : toast("The browser runs on the laptop: install Chrome or Chromium there");
  if (it.kind === "input") return launch(it, () => (NATIVE ? native("switchInput", it.id) : true), `Switching to ${it.name}`);
  if (it.stream || (!NATIVE && IN_HUB && Stream.engineFor(it))) return openInStream(it);
  return launch(it, () => openApp(it));
}

/* The TV's browsers (stream.js): Chromium and Chrome on the laptop, shown full screen here. On a laptop the web
   apps open in them too, inside LocalHub; a new window is only for when this laptop has no browser to use. */
// On the Fire TV the Browser, and plain web pages, run on the TV itself (BrowserActivity): the TV's own quality and frame
// rate. The sites that need Chrome's Widevine (Netflix and the rest) still come from the laptop's Chrome.
// Everything with a web address goes there (saved sites, links from the assistant, YouTube and the like on the web) but the
// Widevine ones; Chromium is the laptop's on purpose. Android apps have no address, so they launch as always.
const nativeWeb = (it) => !!(NATIVE && typeof NATIVE.openBrowser === "function" && it && it.id !== "chromium" && !it.pkg
  && (it.id === "browser" || (/^https?:/.test(it.url || "") && !Stream.needsDrm(it))));
function openInStream(it) {
  remember(it);
  if (nativeWeb(it)) { endLaunch?.(); return void native("openBrowser", it.url || ""); }
  const tile = $(`.app[data-i="${ITEMS.indexOf(it)}"] .icon`)?.getBoundingClientRect();
  Stream.open(it, tile).then((ok) => {
    if (ok || !it.url) return;
    toast("No Chrome or Chromium here to open it in, so it opens in a new window");
    launch(it, () => openApp(it, true));
  });
}

/* On a TV, Java starts the app. On a laptop, the website opens inside LocalHub in one of its browsers,
   or, with none on this laptop, in a new window; coming back to this one settles the icon into the grid. */
function openApp(app, windowOnly, sure) {
  if (!sure && LOCK.lockedApp(app.name) && Date.now() - (OPENED[`app:${app.name}`] || 0) >= lockSpan()) { setTimeout(() => { endLaunch(); unlocked(`app:${app.name}`, app.name, () => (NATIVE && app.pkg ? launch(app, () => openApp(app, windowOnly, true)) : openApp(app, windowOnly, true))); }, 50); return "pending"; }
  if (!sure && (app.id === "browser" || app.id === "chromium") && LOCK.locked("browser") && Date.now() - (OPENED.browser || 0) >= lockSpan()) { setTimeout(() => { endLaunch(); unlocked("browser", "Browser", () => openApp(app, windowOnly, true)); }, 50); return "pending"; }
  // On the Fire TV, the Browser and web pages run on the TV itself (nativeWeb); Chromium and the Widevine sites on the laptop.
  if (!windowOnly && nativeWeb(app)) { openInStream(app); return true; }
  // The Browser, Chromium and saved websites run on the laptop and show here, on a TV too: not Android apps.
  if (!windowOnly && IN_HUB && (app.stream || app.kind === "site") && Stream.engineFor(app)) { openInStream(app); return true; }
  if (NATIVE) return app.pkg ? native("launch", app.pkg) !== false : false;
  if (!windowOnly && IN_HUB && Stream.engineFor(app)) { openInStream(app); return true; }
  if (!app.url) return false;
  const w = window.open(app.url, "_blank", "noopener");
  remember(app);
  if (!w && !document.hidden) {
    // A window opened from a laptop's own keypress always works; one asked for by Alexa or the
    // agent may be blocked by the browser. Then one press of Enter does it.
    S.pendingOpen = app;
    toast(`Press Enter to open ${app.name}`);
    return "pending";
  }
  return true;
}
function remember(app) {
  app.recentAt = Date.now();
  if (NATIVE) return;
  const opened = safeJson((() => { try { return localStorage.getItem("localhub.tv.opened"); } catch { return null; } })(), {}) || {};
  opened[app.id] = app.recentAt;
  try { localStorage.setItem("localhub.tv.opened", JSON.stringify(opened)); } catch { /* storage off */ }
}

function tileOnScreen(it) {
  const all = [...document.querySelectorAll(`.app[data-i="${ITEMS.indexOf(it)}"] .icon`)], seen = all.filter((n) => { const r = n.getBoundingClientRect(); return r.width && r.top >= 0 && r.bottom <= innerHeight; });
  return seen.find((n) => n.closest(".is-focused")) || seen[0] || null;
}
function launch(it, go, note) {
  if (it?.id) { prefs.opens = { ...prefs.opens, [it.id]: Math.min(99999, (prefs.opens?.[it.id] || 0) + 1) }; savePrefs(); }
  // Grows out of its own tile; asked for from elsewhere (a computer, a voice), out of the middle, with no scrolling first.
  const node = tileOnScreen(it);
  const stage = $("#stage").getBoundingClientRect();
  const k = stage.width / 1920;
  const r = node ? node.getBoundingClientRect() : { left: stage.left + 810 * k, top: stage.top + 450 * k, width: 300 * k, height: 180 * k };
  const layer = $("#launch");
  layer.querySelector(".icon")?.remove();
  const holder = document.createElement("div");
  holder.innerHTML = iconHTML(it);
  const icon = holder.firstElementChild;
  // Drawn once at its final size (1.6x the tile, in the middle), starting scaled down over the tile itself.
  const w = r.width / k, h = r.height / k;
  const W = Math.round(w * 1.6), H = Math.round(h * 1.6);
  Object.assign(icon.style, { width: `${W}px`, height: `${H}px`, transform: `translate(${(r.left - stage.left) / k}px, ${(r.top - stage.top) / k}px) scale(${w / W})`, transition: "none" });
  layer.classList.remove("back");
  layer._ending = false;
  layer.prepend(icon);
  $("#launchNote").textContent = NATIVE ? "" : note ? `${note} — on a TV this switches the input` : it.url ? (IN_HUB && Stream.engineFor(it) ? `Opening ${it.name}…` : `Opening ${it.name} in a new window…`) : `${it.name} isn't on this laptop`;
  setOverlay("launch");
  layer.classList.add("on");
  requestAnimationFrame(() => requestAnimationFrame(() => { icon.style.transition = ""; icon.style.transform = `translate(${(1920 - W) / 2}px, ${(1080 - H) / 2}px)`; layer.classList.add("full"); }));
  setTimeout(() => {
    const ok = go();
    if (NATIVE && ok !== false) native("veil"); // home as it looks, ready for the way back
    if (NATIVE && ok !== false) return; // haven.resumed() tidies up when we're back
    if (ok === false && it.url === undefined && it.kind !== "input" && !NATIVE) { setTimeout(endLaunch, 1100); return; }
    if (ok === false) toast(`${it.name} didn't start`);
    setTimeout(endLaunch, ok === "pending" ? 300 : document.hidden ? 0 : 1300);
  }, 200); // the app starts as the screen goes black: Android takes its own time to show it, so start early
}
// Back from the app: the tiles are put in their new order while the black still covers them, then the black and
// the app's tile fade away together over the home screen.
function endLaunch() {
  const layer = $("#launch");
  if (!layer.classList.contains("on") || layer._ending) return;
  layer._ending = true;
  if (S.overlay === "launch") setOverlay(null);
  const away = document.hidden || away_.now;
  const keep = ITEMS[S.i]?.id;
  loadItems();
  S.i = Math.max(0, ITEMS.findIndex((x) => x.id === keep));
  S.shelfId = null;
  renderGrid();
  // Behind the app already: home is put back now, unseen, so the way back is the TV's own fade and nothing moves under it.
  if (NATIVE && away) { layer.classList.remove("on", "full", "back"); layer.querySelector(".icon")?.remove(); layer._ending = false; return; }
  // The fade waits for the home screen to be drawn again (the TV drops its drawing while an app is up: 700-800 ms
  // frames on a Fire TV Stick), so it plays at full speed instead of stalling halfway.
  steadyFrames(1600).then(() => {
    if (!layer._ending) return;
    layer.classList.add("back");
    layer.classList.remove("full");
    setTimeout(() => {
      if (!layer._ending) return;
      layer.classList.remove("on", "back");
      layer.querySelector(".icon")?.remove();
      layer._ending = false;
    }, 380);
  });
}
const away_ = { now: false };
// Resolves once four frames in a row come quickly (the screen is drawn), or after max ms whatever happens.
function steadyFrames(max) {
  return new Promise((done) => {
    const end = performance.now() + max;
    let last = 0, good = 0;
    const tick = (t) => {
      good = last && t - last < 30 ? good + 1 : 0;
      last = t;
      if (good >= 4 || t > end) return done();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
// Another app in front: the screensaver's timer stops (it used to start the screensaver behind the app, loading
// photos while you watched, and Home then landed on it). Back in front, it starts counting again.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { clearTimeout(saverTimer); if (S.overlay === "saver") stopSaver(); endLaunch(); return; }
  endLaunch();
  armSaver();
});

/* ── LocalHub, opened as an app ──────────────────────────────────────────
   The LocalHub tile opens the whole hub, full screen, growing out of its tile like any app. It
   lands on Home's TV view, so what the TV shows is right there to edit (Edit → add, move, remove).
   Back (or the TV button, or the hub's own TV app) comes back here, and the TV picks up the change. */
function openHubApp(where = "/?view=tv#home") {
  if (!IN_HUB) return toast(NATIVE ? "Pair this TV with LocalHub first" : "Open this from LocalHub to open the hub");
  const app = $("#hubApp");
  const frame = $("#hubFrame");
  const tile = $(`.app[data-i="${S.i}"] .icon`)?.getBoundingClientRect();
  if (tile) {
    app.style.setProperty("--ox", `${tile.left + tile.width / 2}px`);
    app.style.setProperty("--oy", `${tile.top + tile.height / 2}px`);
  }
  if (frame.getAttribute("src") !== where) frame.src = where;
  else { try { frame.contentWindow.HUB?.refresh?.(); } catch { /* not loaded yet */ } }
  leaveBar();
  window.HubVoice?.hush?.();
  document.body.classList.add("hub-open");
  setOverlay("hub");
  requestAnimationFrame(() => app.classList.add("on"));
  native("setTyping", true); // the remote's arrows and OK belong to the hub page now; Back still comes here
  setTimeout(() => { try { frame.focus(); } catch { /* fine */ } }, 400);
}

function closeHub() {
  if (S.overlay !== "hub") return;
  $("#hubApp").classList.remove("on");
  document.body.classList.remove("hub-open");
  native("setTyping", false);
  S.zone = "grid";
  setOverlay(null);
  window.focus();
  syncHub(); // the TV layout or the look may have just changed
}
$("#hubDone").addEventListener("click", closeHub);
$("#hubFrame").addEventListener("load", () => {
  // Esc with nothing open in the hub comes back to the TV.
  try {
    const doc = $("#hubFrame").contentDocument;
    doc.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const busy = doc.activeElement && doc.activeElement !== doc.body;
      if (!busy && !doc.querySelector("dialog[open], .sheet.on, .menu.on")) closeHub();
    });
  } catch { /* cross-origin can't happen: it's the same hub */ }
});

/* ── overlays ──────────────────────────────────────────────────────────── */

function setOverlay(name) {
  const was = S.overlay;
  S.overlay = name;
  if ((was === "settings") !== (name === "settings")) paintRail();
  applyFocus();
}

/* Control Center, from the gear at the top right. Everything in it is real: the hub's live state,
   your actual recent chats, and things that do something. TV hardware (sleep, inputs, Wi-Fi,
   Bluetooth) only shows on a TV, where it works. */
const LIVE = { status: null, info: null, chats: null };
async function refreshLive() {
  if (!IN_HUB) return;
  const get = (u) => fetch(u, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [status, info, chats] = await Promise.all([get("/api/tv/status"), get("/api/chat/info"), get("/api/chat/sessions")]);
  LIVE.status = status;
  LIVE.info = info;
  LIVE.chats = chats?.sessions || [];
}

// "Hey LocalHub": the laptop's microphone listens for it (tv/listen.py). Off until it's turned on here.
// The model the TV's Assistant answers with: one of those chosen in LocalHub (its chat's list).
function chatModel() {
  const ms = LIVE.info?.models || [];
  return ms.some(([id]) => id === prefs.modelId) ? prefs.modelId : LIVE.info?.defaultModel || prefs.modelId || "";
}
function modelRow() {
  const ms = LIVE.info?.models || [];
  const name = (ms.find(([id]) => id === chatModel()) || [])[1] || "LocalHub's default";
  return { id: "model", t1: "Model", t2: ms.length > 1 ? "The ones chosen in LocalHub · OK picks the next" : "The one chosen in LocalHub", v: name };
}
const SETUP_URL = "https://trylocalhub.com/setup";

function listenRow() {
  const l = LIVE.status?.listen || {};
  const t2 = !l.on ? "Say it near the laptop: its microphone listens, nothing leaves it"
    : l.state === "listening" ? `Listening on the laptop${l.mic ? ` · ${l.mic.replace(/\s*\(.*$/, "")}` : ""}`
    : l.state === "loading" ? "Starting on the laptop…"
    : l.error || "The laptop's microphone isn't answering";
  return { id: "listen", t1: "Hey LocalHub", t2, v: l.on ? "On" : "Off", on: !!l.on && l.state === "listening" };
}
async function toggleListen() {
  const on = !LIVE.status?.listen?.on;
  try {
    const r = await fetch("/api/tv/listen", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ on }) });
    if (!r.ok) throw new Error(String(r.status));
    LIVE.status = { ...(LIVE.status || {}), listen: await r.json() };
    toast(on ? "Say “Hey LocalHub” near the laptop" : "The laptop stopped listening");
  } catch { toast("LocalHub on the laptop didn't answer"); }
  if (S.overlay === "settings") renderSettings();
  // It takes a few seconds to start: show how it went.
  if (on) setTimeout(() => refreshLive().then(() => { if (S.overlay === "settings") renderSettings(); }), 6000);
}

function voiceState() {
  const w = String(LIVE.status?.whisper || "");
  if (NATIVE) return w === "ready" ? ["TV mic → Whisper", "var(--green)"] : w.startsWith("missing") ? ["Needs Whisper on the laptop", "var(--orange)"] : ["TV mic → Whisper", "var(--green)"];
  if (w === "ready") return ["Whisper, on this computer", "var(--green)"];
  if (w === "loading") return ["Whisper is loading", "var(--orange)"];
  if (w.startsWith("missing")) return ["Browser dictation", "var(--orange)"];
  return ["Whisper, starts when you talk", "var(--green)"];
}

function ccTiles() {
  const tiles = [];
  const [voice, voiceTint] = voiceState();
  const ready = LIVE.info ? LIVE.info.ready !== false : HUB.on;
  tiles.push({
    id: "hub", cls: "status-tile",
    html: `<img src="${HUB_ICON}" alt=""><div><div class="t1">${esc(HUB.name)}</div><div class="lines">
      <span class="k">Hub</span><span class="v"><i style="--c:${HUB.on ? "var(--green)" : "var(--red)"}"></i>${HUB.on ? "Connected" : "Not connected"}</span>
      <span class="k">Assistant</span><span class="v"><i style="--c:${ready ? "var(--green)" : "var(--red)"}"></i>${ready ? "Ready" : "Needs Claude Code"}</span>
      <span class="k">Voice</span><span class="v"><i style="--c:${voiceTint}"></i>${esc(voice)}</span>
    </div></div>`,
  });
  // LocalHub isn't an app on the grid any more: it opens from here.
  tiles.push({ id: "dashboard", cls: "w2", ic: HOUSE_IC, t1: "LocalHub", t2: IN_HUB ? "Open the hub" : "Pair this TV first" });
  tiles.push({ id: "ask", cls: "w2", ic: SYM.mic, t1: "Ask LocalHub", t2: NATIVE ? "⏯ on the remote" : "Space on the keyboard" });
  const chats = (LIVE.chats || []).slice(0, 3);
  if (chats.length) {
    tiles.push({ sect: "Recent chats" });
    for (const c of chats) tiles.push({ id: `chat:${c.id}`, cls: "w4 chat", ic: CHAT_IC, t1: c.title || "Chat", t2: c.running ? "Answering now" : ago(c.updated) });
  }
  tiles.push({ sect: NATIVE ? "This TV" : "This screen" });
  tiles.push({ id: "tvlayout", cls: "w2", ic: SYM.sliders, t1: "TV layout", t2: "Pick what shows here" });
  tiles.push({ id: "saver", cls: "w2", ic: SYM.moon, t1: "Screensaver", t2: "Start now" });
  tiles.push({ id: "settings", cls: "w2", ic: SYM.gear, t1: "Settings", t2: "LocalHub TV" });
  if (NATIVE) {
    const net = safeJson(native("network"), {}) || {};
    tiles.push({ id: "sleep", cls: "w2", ic: SYM.power, t1: "Sleep", t2: "Turn the TV off" });
    tiles.push({ id: "timer", cls: "w2" + (S.sleepAt ? " on" : ""), ic: SYM.timer, t1: "Sleep Timer", t2: S.sleepAt ? `At ${clockText(new Date(S.sleepAt))}` : "Off" });
    if (INPUTS.length) tiles.push({ id: "inputs", cls: "w2", ic: SYM.input, t1: "Inputs", t2: `${INPUTS.length} on this TV` });
    tiles.push({ id: "net", cls: "w2" + (net.connected ? " on" : ""), ic: SYM.wifi, t1: net.kind || "Network", t2: net.connected ? "Connected" : "Offline" });
    tiles.push({ id: "bt", cls: "w2", ic: SYM.bt, t1: "Bluetooth", t2: "Headphones, remotes" });
    tiles.push({ id: "system", cls: "w2", ic: SYM.sliders, t1: "TV Settings", t2: "Fire TV" });
  } else {
    tiles.push({ id: "tvsetup", cls: "w2", ic: SYM.input, t1: "Set up a TV", t2: "Install, connect, pair" });
  }
  return tiles;
}
const HOUSE_IC = sym('<path d="M3 11 12 3l9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>');
const CHAT_IC = sym('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/>');
const KEY_IC = sym('<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>');

let CC = [];
function paintTiles() {
  CC = ccTiles();
  let n = 0;
  $("#ccGrid").innerHTML = CC.map((t) => {
    if (t.sect) return `<div class="cc-sect">${esc(t.sect)}</div>`;
    const i = n++;
    t.i = i;
    if (t.html) return `<div class="cc-tile ${t.cls}" data-i="${i}">${t.html}</div>`;
    return `<div class="cc-tile ${t.cls}" data-i="${i}"><span class="ic">${t.ic}</span><span style="min-width:0"><div class="t1">${esc(t.t1)}</div><div class="t2">${esc(t.t2)}</div></span></div>`;
  }).join("");
  CC = CC.filter((t) => !t.sect);
  S.cc = clamp(S.cc, 0, CC.length - 1);
  paintCC();
}
/* ── the home screen's widgets (top right) and the widget panel (the row's widgets button) ── */
// Home's widgets (widgets.js, the same on the computer and the web), at the top right. Where the remote can stop: each widget,
// or the buttons of one that has some.
// The same widgets as the computer's Home (the board's "desk" list), on the computer's grid: six by four squares, each one
// where it is there and as big, so the two Homes look alike. Only which widgets show is the TV's (no TV remote on the TV).
const BOARD = Wg.createBoard({ screen: "tv", from: "desk", grid: "desk", changed: () => { paintHomeWidgets(); paintClock(); if (S.overlay === "wdetail" && WD.k) drawWidget(); }, music: () => MEDIA });
const SBOARD = Wg.createBoard({ screen: "saver", changed: () => { if (S.overlay === "saver") paintSaverHud(); }, music: () => MEDIA });
const boardHTML = () => (BOARD.ready() ? BOARD.html() : Wg.drawItem({ k: "m", id: "music", size: "w" }, { music: MEDIA }));
setInterval(() => {
  if (document.hidden || !IN_HUB || (S.overlay && !["wpanel", "wdetail", "saver"].includes(S.overlay)) || (S.view !== "home" && S.overlay !== "saver")) return;
  (S.overlay === "saver" ? SBOARD : BOARD).refresh();
  if (S.overlay === "wdetail") { if (WD.k && Wg.W[WD.id]?.tick === 1) drawWidget(); return; }
  const tick = Math.min(...(S.overlay === "saver" ? SBOARD : BOARD).fits().map((x) => Wg.W[x.id]?.tick || 999));
  if (tick === 1) { S.overlay === "saver" ? paintSaverHud() : paintHomeWidgets(); }
}, 1000);
function wgStops() {
  const o = [];
  for (const n of document.querySelectorAll("#homeW .wg-i")) {
    const k = n.dataset.k, inner = n.dataset.wid === "music" ? [...(MEDIA.title ? n.querySelectorAll(".mp-art") : []), ...n.querySelectorAll(".mp-bar.seek:not([hidden])"), ...n.querySelectorAll(".mp-b")] : [...n.querySelectorAll("button[data-wa]")];
    const seen = inner.filter((x) => x.offsetWidth);
    if (seen.length) for (const x of seen) o.push({ key: `${k}|${x.dataset.wa || x.dataset.w || (x.classList.contains("mp-bar") ? "seek" : "art")}`, n: x, item: n, r: x.getBoundingClientRect() });
    else o.push({ key: k, n, item: n, r: n.getBoundingClientRect() });
  }
  const box = $("#homeW")?.getBoundingClientRect();
  return o.filter((x) => x.r.width && (!box || x.r.top < box.bottom - 8));
}
function wgNext(all, cur, dx, dy) {
  const c = cur.r, cx = c.left + c.width / 2, cy = c.top + c.height / 2;
  let best = null, score = Infinity;
  for (const x of all) {
    if (x === cur) continue;
    const r = x.r, mx = r.left + r.width / 2, my = r.top + r.height / 2, a = dx ? (mx - cx) * dx : (my - cy) * dy;
    if (a < 6) continue;
    const off = dx ? Math.max(0, Math.max(r.top, c.top) - Math.min(r.bottom, c.bottom)) : Math.max(0, Math.max(r.left, c.left) - Math.min(r.right, c.right));
    if (dx && off > 0) continue;
    const v = a + off * 3 + Math.abs(dx ? my - cy : mx - cx) * 0.3;
    if (v < score) { score = v; best = x; }
  }
  return best;
}
// OK on where the remote is.
function wgEnter() {
  const at = wgStops().find((x) => x.key === S.mp), [k, act] = String(S.mp).split("|");
  if (!at) return;
  if (at.item.dataset.wid === "music") return !act || act === "art" || act === "seek" ? openFullMusic() : mediaDo(act === "play" ? "toggle" : act);
  if (act) { if (act.startsWith("file:")) return toast("Open files in Files"); BOARD.act(act); return; }
  openHomeCard(at.item);
}
// Hold OK on a widget: its size, its place, or another one.
async function saveBoard(items, said) { if (!IN_HUB) return toast("Pair this TV with LocalHub to change its widgets"); (await BOARD.set(items)) ? said && toast(said) : toast("LocalHub didn't answer"); }
function widgetMenu(k) {
  const it = BOARD.items().find((x) => x.k === k), w = it && Wg.W[it.id];
  if (!w) return addWidgetMenu();
  const l = BOARD.list(), i = l.findIndex((x) => x.k === k);
  showMenu(w.label, [...(w.sizes.length > 1 ? Wg.fitting(l, it, "desk").map((z) => ({ id: `wd:z:${k}:${z}`, label: Wg.SIZE_NAMES[z] + (it.size === z ? "  ✓" : ""), ic: SYM.move })) : []), ...(i > 0 ? [{ id: `wd:up:${k}`, label: "Move earlier", ic: SYM.move }] : []), ...(i < l.length - 1 ? [{ id: `wd:dn:${k}`, label: "Move later", ic: SYM.move }] : []), { id: `wd:rm:${k}`, label: "Remove", ic: SYM.trash }, { id: "wd:add", label: "Add a widget", ic: SYM.plus }]);
}
const addWidgetMenu = () => showMenu("Add a widget", Object.entries(Wg.W).filter(([id, w]) => Wg.can(id, "tv") && Wg.fitting(BOARD.list(), { k: "new", id, size: w.def }, "desk").length).map(([id, w]) => ({ id: `wd:new:${id}`, label: w.label, ic: SYM.plus })));
function showMenu(name, menu) {
  S.menu = menu;
  S.menuAt = 0;
  S.menuFor = null;
  $("#tileMenuName").textContent = name;
  $("#tileMenuList").innerHTML = menu.map((m, i) => `<div class="tilemenu-item" data-m="${i}">${m.ic}<span>${esc(m.label)}</span></div>`).join("");
  paintTileMenu();
  $("#tileMenu").classList.add("on");
  setOverlay("tilemenu");
}
function widgetPick(a) {
  const [act, k, z] = a.split(":"), l = BOARD.items().map((x) => ({ ...x })), i = l.findIndex((x) => x.k === k);
  if (act === "add") return setTimeout(addWidgetMenu, 60);
  if (act === "new") { const nk = BOARD.newKey(); S.zone = "player"; S.mp = nk; const ok = Wg.fitting(BOARD.list(), { k: nk, id: k, size: Wg.W[k].def }, "desk"); return saveBoard([...l, { k: nk, id: k, size: ok.includes(Wg.W[k].def) ? Wg.W[k].def : ok.at(-1) }], `Added ${Wg.W[k].label}`); }
  if (i < 0) return;
  if (act === "z") { const next = Wg.place(l, "desk", k, { size: z }); return next ? saveBoard(next) : toast("No room for that size"); }
  else if (act === "rm") l.splice(i, 1);
  else { const j = i + (act === "up" ? -1 : 1); if (!l[j]) return; [l[i], l[j]] = [l[j], l[i]]; for (const x of l) delete x.at; }
  saveBoard(l);
}
// A widget, full screen.
function drawWidget() {
  const it = BOARD.items().find((x) => x.k === WD.k), w = it && Wg.W[it.id];
  if (!w) return closeHomeCard();
  const box = $("#wdetail > div"), html = Wg.fullHTML(it, BOARD.D, "tv", WD.from);
  if (box._html !== html) {
    const was = box.firstElementChild?.style.fontSize, len = box._html?.length;
    box.innerHTML = box._html = html;
    if (was && Math.abs(len - html.length) < 12) box.firstElementChild.style.fontSize = was; else if ($("#wdetail").classList.contains("on")) Wg.fitFull(box, WD.from, 1480, 850);
  }
  const stops = [...box.querySelectorAll("button[data-wa]")];
  stops.forEach((n, i) => n.classList.toggle("sel", i === Math.min(WD.at || 0, stops.length - 1)));
}
function openHomeCard(n) {
  if (!n) return;
  const box = $("#wdetail > div"), w = Wg.W[n.dataset.wid];
  if (!w) return;
  if (n.dataset.wid === "music") return openFullMusic();
  WD.music = false;
  WD.k = n.dataset.k;
  WD.id = n.dataset.wid;
  WD.at = 0;
  WD.from = n;
  w.open?.();
  box._html = "";
  box.scrollTop = 0;
  BOARD.refresh(w.fullNeeds || []);
  drawWidget();
  $("#wdetail").classList.remove("music", "going");
  $("#wdetail").classList.add("on");
  Wg.fitFull(box, n, 1480, 850);
  setOverlay("wdetail");
  Panel.grow(box, n);
}
function widgetKey(name) {
  const box = $("#wdetail > div"), stops = [...box.querySelectorAll("button[data-wa]")];
  if (stops.length && ["up", "left", "down", "right"].includes(name)) {
    // Where the arrow points: a month is a grid.
    const all = stops.map((n, i) => ({ n, i, r: n.getBoundingClientRect() })), to = wgNext(all, all[Math.min(WD.at || 0, all.length - 1)], name === "left" ? -1 : name === "right" ? 1 : 0, name === "up" ? -1 : name === "down" ? 1 : 0);
    if (to) WD.at = to.i; else if (name === "up" || name === "down") box.scrollTop += name === "down" ? 160 : -160;
    drawWidget();
    return to && to.n.scrollIntoView?.({ block: "nearest" });
  }
  if (stops.length && name === "enter") return BOARD.act(stops[Math.min(WD.at || 0, stops.length - 1)].dataset.wa);
  if (name === "up" || name === "down") return void (box.scrollTop += name === "down" ? 160 : -160);
  if (["back", "enter", "menu", "home"].includes(name)) closeHomeCard();
}
// The song, full screen: the cover on the player opens it.
const WD = { music: false, words: null, key: "", sel: "play", from: null };
function drawFull() {
  const key = `${MEDIA.title}|${MEDIA.artist}`, box = $("#wdetail > div");
  Panel.paintFull(box, MEDIA, WD.key === key ? WD.words : null, { show: localStorage.getItem("lh-words") !== "0", ask: WD.ask, on: HUB_LYRICS });
  box.querySelectorAll("[data-w]").forEach((n) => n.classList.toggle("sel", n.dataset.w === WD.sel));
  box.querySelector(".mp-bar")?.classList.toggle("sel", WD.sel === "bar");
  Panel.syncPlayer(box, MEDIA);
  Panel.syncWords(box, MEDIA, WD.words);
  if (WD.key !== key && MEDIA.title && IN_HUB) {
    WD.key = key;
    WD.words = null;
    fetch(`/api/music/lyrics?${new URLSearchParams({ title: MEDIA.title, artist: MEDIA.artist || "", dur: String(MEDIA.dur || ""), album: MEDIA.album || "" })}`, { cache: "no-store" }).then((r) => r.json()).catch(() => ({ lines: [], plain: [] })).then((w) => { if (WD.key === key) { WD.words = w; if (WD.music) drawFull(); } });
  }
}
function openFullMusic() {
  const box = $("#wdetail > div");
  WD.music = true;
  WD.k = "";
  WD.sel = "play";
  WD.ask = false;
  box.style.width = box.style.height = "";
  WD.from = $("#homeW .mp-art");
  box._html = "";
  box.innerHTML = "";
  $("#wdetail").classList.add("on", "music");
  drawFull();
  setOverlay("wdetail");
  Panel.growSong(box, WD.from);
  readHubMusic();
}
function fullKey(name) {
  const bar = $("#wdetail .mp-bar.seek:not([hidden])");
  if (WD.sel === "bar" && bar) {
    if (name === "left" || name === "right") return mediaSkip(name === "right" ? 10 : -10);
    if (name === "down" || name === "enter") { WD.sel = "play"; return drawFull(); }
  } else if (name === "up" && bar) { WD.sel = "bar"; return drawFull(); }
  const row = [...$("#wdetail").querySelectorAll("[data-w]")].filter((n) => !n.hidden).map((n) => n.dataset.w), at = row.indexOf(WD.sel);
  if (name === "left" || name === "right") { WD.sel = row[clamp(at + (name === "right" ? 1 : -1), 0, row.length - 1)]; return drawFull(); }
  if (name === "up" || name === "down") return void $("#wdetail .mpf-ly")?.scrollBy({ top: name === "down" ? 220 : -220, behavior: "smooth" });
  if (name === "enter") {
    if (WD.sel === "open") return toast(`Playing in ${MEDIA.app || "an app"} on your computer`);
    if (WD.sel === "words") { if (HUB_LYRICS === false) WD.ask = !WD.ask; else localStorage.setItem("lh-words", localStorage.getItem("lh-words") === "0" ? "1" : "0"); return drawFull(); }
    if (WD.sel !== "lyrics") { mediaDo(WD.sel === "play" ? "toggle" : WD.sel); return setTimeout(drawFull, 60); }
    WD.sel = "play";
    return void fetch("/api/music/lyrics", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: '{"on":true}' }).then(() => { HUB_LYRICS = true; WD.ask = false; WD.words = null; WD.key = ""; drawFull(); }, () => {});
  }
  if (name === "back" || name === "menu" || name === "home") closeHomeCard();
}
function closeHomeCard() {
  const box = $("#wdetail > div"), el = $("#wdetail");
  const song = WD.music;
  WD.music = false;
  setOverlay(null);
  paintHomeWidgets();
  el.classList.add("going");
  (song ? Panel.growSong(box, WD.from?.isConnected ? WD.from : $("#homeW .mp-art"), true) : Panel.grow(box, WD.from, true)).then(() => { el.classList.remove("on", "music", "going"); box.getAnimations?.().forEach((a) => a.cancel()); });
}
function paintHomeWidgets() {
  const box = $("#homeW");
  if (!box) return;
  const html = boardHTML();
  if (!box.firstElementChild) box.innerHTML = '<div class="wg"></div>';
  Wg.put(box.firstElementChild, html);
  Panel.syncPlayer(box, MEDIA);
  const here = S.zone === "player" && !S.overlay && S.view === "home" ? S.mp : "";
  box.querySelectorAll(".sel").forEach((n) => n.classList.remove("sel"));
  if (here) (wgStops().find((x) => x.key === here) || {}).n?.classList.add("sel");
}
// What is playing, kept fresh while Home is what you see.
setInterval(() => { if (!NATIVE || document.hidden || S.overlay || S.view !== "home") return; const was = songKey(MEDIA); readMedia(); if (songKey(MEDIA) !== was) paintHomeWidgets(); }, 5000);
const WP_IC = Panel.IC;
// Some TVs take the volume keys themselves and the stick's own level never moves: then there's no slider to offer.
let volStuck = false;
function volState() { return NATIVE ? { ...(safeJson(native("volume", 0), {}) || {}), ...(volStuck ? { fixed: true } : {}) } : {}; }
function volStep(dir) {
  const was = volState(), now = safeJson(native("volume", dir), {}) || {};
  if (!was.fixed && now.level === was.level && (dir > 0 ? was.level < was.max : was.level > 0)) volStuck = true;
}

// Brightness: LocalHub dims the picture itself, as an app can't reach the TV's backlight. The TV app's shade lies over
// every app (it needs the "draw over other apps" grant); without it, and on a laptop, only LocalHub's own screen dims.
const DIM_MIN = 20;
const brightness = () => clamp(Math.round(Number(prefs.brightness ?? 100)) || 100, DIM_MIN, 100);
function applyBrightness() {
  const shade = $("#dimShade"), b = brightness();
  const over = NATIVE && native("dim", 100 - b) === true;
  if (shade) { shade.hidden = over || b >= 100; shade.style.opacity = over ? 0 : (100 - b) / 100; }
}
function setBrightness(v) {
  prefs.brightness = clamp(v, DIM_MIN, 100);
  savePrefs();
  applyBrightness();
}

// What's playing on the TV (Spotify, Amazon Music, a video): its buttons work with the same keys a remote sends. The
// title and picture need "notification access", granted once; without it the player still plays, pauses and skips.
let MEDIA = {};
const songKey = (m) => JSON.stringify({ ...m, pos: 0, got: 0 });
let mediaTimer = null;
// With nothing on the TV itself, it's what the computer (or your Spotify) is playing, and the buttons work that.
let HUB_MEDIA = null, HUB_LYRICS, SYS = null, sysAt = 0;
async function readHubMusic() {
  if (!IN_HUB || document.hidden || (S.overlay && S.overlay !== "wpanel" && S.overlay !== "wdetail" && S.overlay !== "saver") || (S.view !== "home" && S.overlay !== "saver")) return;
  try { const t = performance.now(), r = await ((e) => { if (e) delete window.__early["/api/music"]; return e || fetch("/api/music", { cache: "no-store" }); })(window.__early?.["/api/music"]), j = r.ok ? await r.json() : null, n = j?.now; if (j) HUB_LYRICS = !!j.lyrics; HUB_MEDIA = n && n.title ? Panel.noted(n, (t + performance.now()) / 2) : null; } catch { /* as it was: one missed ask isn't silence */ }
  // The computer's card, a few times a minute: the TV has better things to do.
  let sysNew = false;
  if (false) { sysAt = Date.now(); try { const r = await fetch("/api/desk/system", { cache: "no-store" }); SYS = r.ok ? await r.json() : null; sysNew = true; } catch { SYS = null; } }
  const was = songKey(MEDIA);
  readMedia();
  if (sysNew || songKey(MEDIA) !== was) { paintHomeWidgets(); if (S.overlay === "saver") paintSaverHud(); if (S.overlay === "wpanel") paintWpanel(); if (S.overlay === "wdetail" && WD.music) drawFull(); }
}
setInterval(readHubMusic, 5000);
setInterval(() => { if (S.overlay === "wdetail" && WD.music) readHubMusic(); }, 1500);
setInterval(() => { if (S.overlay === "wdetail" && WD.music && !document.hidden) { readMediaPos(); Panel.syncWords($("#wdetail"), MEDIA, WD.words); } }, 200);
const readMediaPos = () => { if (MEDIA.hub && HUB_MEDIA && HUB_MEDIA.title === MEDIA.title) { MEDIA.pos = HUB_MEDIA.pos; MEDIA.got = HUB_MEDIA.got; } };
// The position moves on by itself between asks.
setInterval(() => { if (S.overlay === "saver" && !document.hidden) Panel.syncPlayer($("#saverHud"), MEDIA); }, 1000);
setInterval(() => { if (document.hidden || (S.overlay && S.overlay !== "wpanel" && S.overlay !== "wdetail") || S.view !== "home") return; if (S.overlay === "wdetail") { if (WD.music) { Panel.syncPlayer($("#wdetail"), MEDIA); Panel.syncWords($("#wdetail"), MEDIA, WD.words); } return; } Panel.syncPlayer($("#homeW"), MEDIA); if (S.overlay === "wpanel") Panel.syncPlayer($("#wpList"), MEDIA); }, 1000);
setTimeout(readHubMusic, 2500);
function readMedia() {
  const own = NATIVE ? safeJson(native("media", "state"), {}) || {} : {};
  // The hub's song, as the computer's Home shows it (paused too), and its buttons work the hub's player. What plays on the TV
  // itself only when the hub has nothing, or has a song paused while the TV plays one, or the hub's song is this TV's
  // (its own session says more, and its buttons are quicker).
  const hub = HUB_MEDIA && !(own.title && (HUB_MEDIA.from === "tv" || (!HUB_MEDIA.playing && own.playing)));
  MEDIA = hub ? { ...HUB_MEDIA, hub: true } : Panel.noted(own);
}
// Ten seconds a press, and several presses are one move.
let skipTo = null, skipTimer = 0;
function mediaSkip(by) {
  const at = skipTo ?? MEDIA.pos + (MEDIA.playing ? (performance.now() - (MEDIA.got || performance.now())) / 1000 : 0);
  if (!Number.isFinite(at) || !(MEDIA.dur > 0)) return;
  skipTo = clamp(at + by, 0, Math.max(0, MEDIA.dur - 1));
  const put = () => { MEDIA.pos = skipTo; Panel.noted(MEDIA); if (HUB_MEDIA && MEDIA.hub) { HUB_MEDIA.pos = MEDIA.pos; HUB_MEDIA.got = MEDIA.got; } Panel.syncPlayer($("#homeW"), MEDIA); if (S.overlay === "wdetail") { Panel.syncPlayer($("#wdetail"), MEDIA); const b = $("#wdetail .mpf-ly"); b?._free?.(); } };
  put();
  toast(`${by > 0 ? "Forward" : "Back"} 10 seconds`);
  clearTimeout(skipTimer);
  skipTimer = setTimeout(() => {
    const to = skipTo;
    put();
    skipTo = null;
    if (!MEDIA.hub) return NATIVE && native("media", `seek:${to}`);
    fetch("/api/music/do", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ action: "seek", to, from: MEDIA.from }) }).then((r) => r.json()).then((r) => { if (!r.ok) toast(r.error || "That player doesn't allow it"); setTimeout(readHubMusic, 900); }, () => toast("LocalHub didn't answer"));
  }, 450);
}
function mediaDo(act) {
  if (MEDIA.hub) {
    MEDIA = { ...MEDIA, playing: act === "toggle" ? !MEDIA.playing : MEDIA.playing };
    paintHomeWidgets();
    fetch("/api/music/do", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ action: act, from: MEDIA.from }) })
      .then((r) => r.json()).then((r) => { if (!r.ok) toast(r.error || "That didn't go through"); setTimeout(readHubMusic, 600); }, () => toast("LocalHub didn't answer"));
    return;
  }
  if (!NATIVE) return toast("The player works on the TV");
  native("media", act);
  setTimeout(() => { readMedia(); if (S.overlay === "wpanel") paintWpanel(); paintHomeWidgets(); }, 500);
}
const playerHTML = () => Panel.player(MEDIA);
const homeWeatherOn = () => (SETTINGS?.widgets?.tv || []).some((w) => (w?.id || w?.[0]) === "weather");
async function toggleHomeWeather() {
  if (!IN_HUB) return toast("Pair this TV with LocalHub to change its widgets");
  const now = (SETTINGS?.widgets?.tv || []).map((w) => (Array.isArray(w) ? { key: `t-${w[0]}`, id: w[0], size: w[1] } : w));
  const tv = homeWeatherOn() ? now.filter((w) => w.id !== "weather") : [...now, { key: "t-weather", id: "weather", size: "l" }];
  try {
    const r = await fetch("/api/hub/settings", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ widgets: { tv } }) });
    if (!r.ok) return toast("LocalHub couldn't save that");
    await syncHub();
    paintHomeWidgets();
    paintWpanel();
  } catch { toast("LocalHub didn't answer"); }
}
const CLOCKS = ["Time and date", "Time", "Off"];
function wpHTML() {
  const v = volState(), canVol = NATIVE && !v.fixed && v.max;
  const pct = canVol ? Math.round((v.level / v.max) * 100) : 0;
  const { slider, round, pill } = Panel;
  const wx = WX.body ? wxCard(WX.body, INPUTS.length ? "s" : "m") : `<div class="t2">${WX.err ? "Weather isn’t available right now" : "Finding the weather…"}</div>`;
  return `${playerHTML()}${slider("brightness", brightness(), WP_IC.sun, "Brightness")}${slider("volume", pct, WP_IC.vol, "Volume", !canVol)}`
    + round("timer", SYM.timer, S.sleepAt ? clockText(new Date(S.sleepAt)) : "Timer", !!S.sleepAt) + round("saver", SYM.moon, "Screensaver") + round("picture", WP_IC.pic, "Picture") + round("settings", SYM.gear, "Settings")
    + INPUTS.map((i) => pill(`input:${i.id}`, WP_IC.input, i.name, i.sub || "Input")).join("")
    + pill("homeclock", WP_IC.clock, "Home clock", prefs.homeClock || CLOCKS[0], (prefs.homeClock || CLOCKS[0]) !== "Off")
    + pill("addwidget", WP_IC.plus, "Add a widget", "Hold OK on one to change it")
    + `<div class="wpx">${wx}</div>`;
}
function paintWpanel() {
  const list = $("#wpList"), html = wpHTML();
  // Only what changed: the panel is rebuilt when its content changes, the selection just moves.
  if (list._html !== html) { list.innerHTML = html; list._html = html; }
  S.wpAt = S.wpAt || "play";
  list.querySelectorAll("[data-w]").forEach((n) => { n.classList.toggle("sel", n.dataset.w === S.wpAt); n.classList.toggle("grab", n.dataset.w === S.wpGrab); });
}
function openWidgets() {
  loadWeather();
  readMedia();
  S.wpAt = "play";
  S.wpGrab = null;
  paintWpanel();
  $("#wpanel").classList.add("on");
  setOverlay("wpanel");
  clearInterval(mediaTimer);
  if (NATIVE) mediaTimer = setInterval(() => { if (S.overlay !== "wpanel") return clearInterval(mediaTimer); readMedia(); paintWpanel(); }, 2000);
}
function closeWidgets() {
  clearInterval(mediaTimer);
  S.wpGrab = null;
  $("#wpanel").classList.remove("on");
  setOverlay(null);
}
function wpMove(dx, dy) {
  const all = [...$("#wpList").querySelectorAll("[data-w]")];
  const a = all.find((n) => n.dataset.w === S.wpAt)?.getBoundingClientRect();
  if (!a) return false;
  let best = null, score = Infinity;
  for (const n of all) {
    if (n.dataset.w === S.wpAt) continue;
    const b = n.getBoundingClientRect();
    // Past this one's edge in that direction, then how far off line it is (0 when they overlap across).
    const main = dx ? (dx > 0 ? b.left - a.right : a.left - b.right) : (dy > 0 ? b.top - a.bottom : a.top - b.bottom);
    if (main < -2) continue;
    const off = dx ? Math.max(0, b.top - a.bottom, a.top - b.bottom) : Math.max(0, b.left - a.right, a.left - b.right);
    const mid = dx ? Math.abs(b.top + b.height / 2 - a.top - a.height / 2) : Math.abs(b.left + b.width / 2 - a.left - a.width / 2);
    const s = main + off * 4 + mid * .5;
    if (s < score) { score = s; best = n; }
  }
  if (!best) return false;
  S.wpAt = best.dataset.w;
  best.scrollIntoView({ block: "nearest" });
  paintWpanel();
  return true;
}
function wpSlide(id, dir) {
  if (id === "brightness") setBrightness(brightness() + dir * 10);
  else { volStep(dir); if (volStuck) S.wpGrab = null; }
  paintWpanel();
}
function wpKey(name) {
  const id = S.wpAt;
  // A slider that's held: Up and Down change it, OK or Back lets go.
  if (S.wpGrab) {
    if (name === "up") return wpSlide(S.wpGrab, 1);
    if (name === "down") return wpSlide(S.wpGrab, -1);
    S.wpGrab = null;
    if (name === "enter" || name === "back") return paintWpanel();
  }
  if (name === "left") return wpMove(-1, 0) || closeWidgets();
  if (name === "right") return void wpMove(1, 0);
  if (name === "up") return void wpMove(0, -1);
  if (name === "down") return void wpMove(0, 1);
  if (name === "back" || name === "menu") return closeWidgets();
  if (name !== "enter") return;
  if (id === "prev" || id === "next") return mediaDo(id);
  if (id === "play") return mediaDo("toggle");
  if (id === "brightness") { S.wpGrab = id; return paintWpanel(); }
  if (id === "volume") {
    const v = volState();
    if (!NATIVE || v.fixed || !v.max) return toast("Use your TV's remote for the volume");
    S.wpGrab = id;
    return paintWpanel();
  }
  if (id === "timer") { cycleSleepTimer(); return paintWpanel(); }
  if (id === "addwidget") { closeWidgets(); return setTimeout(addWidgetMenu, 250); }
  if (id === "homeclock") {
    prefs.homeClock = CLOCKS[(CLOCKS.indexOf(prefs.homeClock || CLOCKS[0]) + 1) % CLOCKS.length];
    savePrefs();
    tick();
    return paintWpanel();
  }
  if (id === "homeweather") return toggleHomeWeather();
  if (id.startsWith("input:")) { const input = INPUTS.find((i) => `input:${i.id}` === id); closeWidgets(); return input && runIntent({ type: "input", input }); }
  closeWidgets();
  if (id === "picture") return native("openDisplaySettings");
  if (id === "saver") return startSaver();
  if (id === "settings") return openSettings();
}

function openCC() {
  S.cc = 0;
  paintTiles();
  $("#cc").classList.add("on");
  $("#scrim").classList.add("on");
  document.body.classList.add("cc-open");
  setOverlay("cc");
  // The hub's live state and your chats, fresh each time it opens.
  refreshLive().then(() => { if (S.overlay === "cc") { const keep = CC[S.cc]?.id; paintTiles(); const k = CC.findIndex((t) => t.id === keep); if (k >= 0) { S.cc = k; paintCC(); } } });
}
function closeCC() {
  $("#cc").classList.remove("on");
  $("#scrim").classList.remove("on");
  document.body.classList.remove("cc-open");
  if (S.zone === "status") S.zone = "grid";
  setOverlay(null);
}
function paintCC() {
  document.querySelectorAll(".cc-tile[data-i]").forEach((n) => n.classList.toggle("is-sel", Number(n.dataset.i) === S.cc));
  // The sheet scrolls when it holds more than fits; keep the selection in view.
  document.querySelector(".cc-tile.is-sel")?.scrollIntoView({ block: "nearest" });
}
function ccMove(dx, dy) {
  const tiles = [...document.querySelectorAll(".cc-tile[data-i]")];
  const a = tiles[S.cc]?.getBoundingClientRect();
  if (!a) return;
  let best = S.cc, score = Infinity;
  tiles.forEach((n, i) => {
    if (i === S.cc) return;
    const b = n.getBoundingClientRect();
    const ddx = b.left + b.width / 2 - (a.left + a.width / 2);
    const ddy = b.top + b.height / 2 - (a.top + a.height / 2);
    if ((dx && Math.sign(ddx) !== dx) || (dy && Math.sign(ddy) !== dy) || (dx && Math.abs(ddx) < 4) || (dy && Math.abs(ddy) < 4)) return;
    const s = (dx ? Math.abs(ddx) : Math.abs(ddy)) + (dx ? Math.abs(ddy) : Math.abs(ddx)) * 2.2;
    if (s < score) { score = s; best = i; }
  });
  if (dy < 0 && best === S.cc) return closeCC();
  S.cc = best;
  paintCC();
}
function ccActivate() {
  const id = CC[S.cc]?.id || "";
  if (id === "timer") return cycleSleepTimer();
  if (id === "help") { prefs.help = !prefs.help; savePrefs(); showKeys(prefs.help); return paintTiles(); }
  closeCC();
  if (id === "hub" || id === "tvlayout" || id === "dashboard") return openHubApp();
  if (id === "tvsetup") return openHubApp("/#tv-setup");
  if (id === "ask") return startVoice();
  if (id.startsWith("chat:")) { if (window.HubChat?.openChat) { S.zone = "bar"; return window.HubChat.openChat(id.slice(5)); } return toast("The chat isn't loaded"); }
  if (id === "inputs") return openWidgets();
  if (id === "saver") return startSaver();
  if (id === "sleep") return sleepNow();
  if (id === "net") return native("openNetworkSettings");
  if (id === "bt") return native("openBluetoothSettings");
  if (id === "system") return native("openSystemSettings");
  if (id === "settings") return openSettings();
}
function sleepNow() {
  if (!NATIVE) return toast("A TV would go to sleep now");
  if (native("sleep") !== false) return;
  // Fire OS doesn't let an app here do it; the hub can.
  if (!IN_HUB) return toast("Use the remote's Power button");
  fetch("/api/tv/power", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ on: false }) })
    .then((r) => r.json()).then((r) => { if (r.error) toast(r.error); }, () => toast("LocalHub didn't answer"));
}
const TIMER_STEPS = [0, 30, 60, 90, 120];
function cycleSleepTimer() {
  const left = S.sleepAt ? Math.round((S.sleepAt - Date.now()) / 60000) : 0;
  const next = TIMER_STEPS.find((m) => m > left + 1) || 0;
  clearTimeout(S.sleepTimer);
  S.sleepAt = next ? Date.now() + next * 60000 : 0;
  if (next) S.sleepTimer = setTimeout(sleepNow, next * 60000);
  toast(next ? `Sleeping in ${next} minutes` : "Sleep timer off");
  paintTiles();
}

/* Settings: tvOS — the icon on the left, the list on the right */
// The TV app's status, asked at most every 15 s: asking took ~9 ms of each Settings opening.
let NATIVE_STATUS = { at: 0, v: {} };
function nativeStatus() {
  if (!NATIVE) return {};
  if (Date.now() - NATIVE_STATUS.at > 15_000) NATIVE_STATUS = { at: Date.now(), v: safeJson(native("status"), {}) };
  return NATIVE_STATUS.v;
}
// Voice: Off, Read answers, or Conversation (talk back and forth). From the old rows if it was never set.
function voicePref() {
  if (["Off", "Read answers", "Conversation"].includes(prefs.voice)) return prefs.voice;
  return prefs.voicemode === "On" ? "Conversation" : prefs.speak === "Off" ? "Off" : "Read answers";
}
const speakMode = () => ({ Off: "Off", "Read answers": "Always", Conversation: "Always" })[voicePref()];

function settingsModel() {
  const st = nativeStatus();
  // The connection to LocalHub is one row; OK on it offers search again, the address, pairing and forgetting.
  const hubRows = NATIVE
    ? [{ id: "conn", t1: "LocalHub", t2: HUB.url ? `${HUB.url.replace(/^https?:\/\//, "")}${HUB.paired ? " · paired" : " · not paired"}` : "Look for it on this network", v: HUB.searching ? "Searching…" : HUB.on ? "Connected" : HUB.url ? "Not answering" : "Search", on: HUB.on && HUB.paired }]
    : [{ info: true, t1: "LocalHub", t2: IN_HUB ? "This screen is served by LocalHub" : "Open it from LocalHub at /tv/", v: HUB.on ? "Connected" : "Not connected", on: HUB.on },
       ...(IN_HUB ? [{ id: "tvsetup", t1: "Set up a TV", t2: "Put LocalHub TV on a television and pair it", v: "" }] : [])];
  return [
    { title: "Settings" },
    { group: "Home Screen" },
    { key: "clock", t1: "Clock", t2: "Top left, and on the screensaver", values: ["12-hour", "24-hour"] },
    { key: "zone", t1: "Time zone", t2: "The computer’s, or the one the TV is set to", values: ["This computer’s", "The TV’s own"] },
    { id: "clockStyle", t1: "Clock style", t2: "The same on every screen; more in LocalHub on the computer", v: clockVal("clockStyle") }, { id: "clockFont", t1: "Clock font", t2: "", v: clockVal("clockFont") }, { id: "clockColor", t1: "Clock color", t2: "", v: clockVal("clockColor") }, { id: "clockSize", t1: "Clock size", t2: "On Home and the screensaver", v: clockVal("clockSize") }, { id: "clockDate", t1: "Date", t2: "With the clock", v: clockVal("clockDate") },
    { key: "homeClock", t1: "Home clock", t2: "What the top left of the home screen shows", values: ["Time and date", "Time", "Off"] },
    ...(S.inputCount ? [{ key: "inputs", t1: "HDMI inputs", t2: "Shown in the Sidebar", toggle: true }] : []), // only on a TV that has some
    { id: "sortapps", t1: "Sort apps", t2: "The order of the tiles on Home", v: SORTS[sortMode()] },
    { key: "saver", t1: "Screensaver", t2: "After the remote has been still", values: ["Off", "2 min", "5 min", "10 min", "15 min"] },
    IN_HUB && !PREVIEW
      ? { id: "saverSource", t1: "Screensaver photos", t2: saverSourceNote(), v: saverSourceName() }
      : { info: true, t1: "Screensaver photos", t2: "Chosen in LocalHub", v: "Wallpapers" },

    ...((SETTINGS?.tv?.hidden || []).length ? [{ id: "unhide", t1: "Hidden apps", t2: "Hold OK on a tile to hide it. This shows them all again", v: `${SETTINGS.tv.hidden.length} hidden` }] : []),
    ...(IN_HUB && !PREVIEW ? [{ id: "wall", t1: "Wallpaper", t2: "Pick one here: it changes straight away", v: wallName(SETTINGS?.wallpaper?.current ?? "aurora") }] : []),
    { id: "look", t1: "Home widgets", t2: "Opens LocalHub, where the TV's widgets are chosen", v: "" },
    { group: "Assistant" },
    ...hubRows,
    { key: "ttsVoice", t1: "Assistant voice", t2: "Kokoro, on the laptop: a natural voice", values: ["Heart", "Bella", "Nicole", "Michael", "Fenrir", "Emma", "George"] },
    { key: "voice", t1: "Voice", t2: { Off: "The assistant only writes", "Read answers": "Answers are read aloud", Conversation: "Talk back and forth: it answers aloud, then it's your turn" }[voicePref()], values: ["Off", "Read answers", "Conversation"] },
    ...(IN_HUB ? [listenRow(), modelRow()] : []),
    ...(!NATIVE ? [{ key: "help", t1: "Keyboard help", t2: "The remote's keys, along the top", toggle: true }] : []),
    { group: "Remotes and Devices" },
    ...(NATIVE && typeof NATIVE.openControllers === "function" ? [{ id: "pairctl", t1: "Connect a remote or controller", t2: "Fire TV's own Bluetooth page", v: "" }] : []),
    { id: "buttons", t1: "Fire TV remote", t2: buttonSummary(), v: "" },
    { group: "About" },
    { id: "setup", t1: "Set up LocalHub", t2: "trylocalhub.com/setup · opens here, in the TV's browser", v: "" },
    { info: true, t1: "Version", t2: NATIVE ? "LocalHub TV for Fire TV" : "LocalHub TV on this laptop", v: NATIVE ? st.version || "?" : LIVE.status?.version ? `LocalHub ${LIVE.status.version}` : "LocalHub" },
  ];
}
const cap = (s) => String(s).replace(/(^|-)(\w)/g, (_, a, b) => (a ? " " : "") + b.toUpperCase());
const selectable = (it) => it && !it.group && !it.info && !it.title;
const valueOf = (it) => (it.toggle ? (prefs[it.key] ? "On" : "Off") : it.values ? prefs[it.key] : it.v ?? "");
function renderSettings() {
  const model = (S.setModel = settingsModel());
  const track = $("#setTrack");
  const html = model.map((it, i) => {
    if (it.title) return `<h1 class="set-title">${esc(it.title)}</h1>`;
    if (it.group) return `<div class="set-group">${esc(it.group)}</div>`;
    const v = valueOf(it);
    return `<div class="row${it.info ? " info" : ""}" data-i="${i}"><div class="txt"><div class="t1">${esc(it.t1)}</div>${it.t2 ? `<div class="t2">${esc(it.t2)}</div>` : ""}</div><div class="v${it.on || v === "On" ? " on" : ""}">${esc(v)}${SYM.chev}</div></div>`;
  }).join("");
  // Settings is drawn again once the hub's live state arrives: only rebuild the list if something in it changed.
  if (track._html !== html) { track.innerHTML = html; track._html = html; track._tops = null; }
  if (!selectable(model[S.set])) S.set = model.findIndex(selectable);
  paintSettings();
}
function paintSettings() {
  document.querySelectorAll("#setTrack .row").forEach((n) => n.classList.toggle("is-sel", Number(n.dataset.i) === S.set));
  const row = $(`#setTrack .row[data-i="${S.set}"]`);
  if (!row) return;
  const track = $("#setTrack");
  // Each row's place in the list, measured once per list (measuring on every opening forced a whole layout pass
  // while Settings faded in).
  if (!track._tops) {
    track._tops = {};
    document.querySelectorAll("#setTrack .row").forEach((n) => { track._tops[n.dataset.i] = n.offsetParent === track ? n.offsetTop : n.offsetTop - track.offsetTop; });
  }
  const y = track._tops[S.set] ?? 0;
  track.style.transform = `translateY(${-Math.max(0, y - 380)}px)`;
}
function openSettings() {
  if (LOCK.locked("settings") && Date.now() - (OPENED.settings || 0) >= lockSpan()) return unlocked("settings", "Settings", () => openSettings());
  renderSettings();
  $("#settings").classList.add("on");
  setOverlay("settings");
  // The hub's live state is asked for once Settings has faded in: starting three requests took ~9 ms of the key press.
  setTimeout(() => refreshLive().then(() => { if (S.overlay === "settings") renderSettings(); }), 400);
}
function closeSettings() { $("#settings").classList.remove("on"); setOverlay(null); }
function settingsMove(d) {
  const m = S.setModel;
  for (let i = S.set + d; i >= 0 && i < m.length; i += d) if (selectable(m[i])) { S.set = i; break; }
  paintSettings();
}
function settingsActivate() {
  const it = S.setModel[S.set];
  if (!it) return;
  if (it.toggle) prefs[it.key] = !prefs[it.key];
  else if (it.values) prefs[it.key] = it.values[(it.values.indexOf(prefs[it.key]) + 1) % it.values.length];
  else if (it.id === "find") { HUB.searching = true; native("findHub"); toast("Looking for LocalHub…"); }
  else if (it.id === "address") return openModal("LocalHub address", "The laptop's address on your network, and the hub's port.", HUB.url.replace(/^https?:\/\//, ""), (v) => { native("setHub", v.trim()); HUB.paired = false; probeNative(); });
  else if (it.id === "pair") return openPairing();
  else if (it.id === "saverSource") return cycleSaverSource();
  else if (CLOCK_SET[it.id]) return cycleClock(it.id);
  else if (it.id === "wall") return openWallPicker();
  else if (it.id === "conn") return openConnMenu();
  else if (it.id === "listen") return toggleListen();
  else if (it.id === "pairctl") return native("openControllers");
  else if (it.id === "buttons") return openButtons();
  else if (it.id === "model") { const ms = LIVE.info?.models || []; if (ms.length) { const i = ms.findIndex(([id]) => id === chatModel()); prefs.modelId = ms[(i + 1) % ms.length][0]; } }
  else if (it.id === "setup") { closeSettings(); S.backToSettings = true; return Stream.open({ id: "url:setup", name: "Set up LocalHub", url: SETUP_URL, kind: "site", bg: "#26272d", fg: "#ffffff", letter: "L" }); }

  else if (it.id === "sortapps") { const k = Object.keys(SORTS); setSort(k[(k.indexOf(sortMode()) + 1) % k.length]); renderSettings(); }
  else if (it.id === "unhide") return saveTv({ hidden: null }, "Every app is back").then(renderSettings);
  else if (it.id === "reorder") return saveTv({ apps: null }, "Apps are back in recent order").then(renderSettings);
  else if (it.id === "look") { closeSettings(); return openHubApp(); }
  else if (it.id === "tvsetup") { closeSettings(); return openHubApp("/#tv-setup"); }
  else if (it.id === "forget") { native("forgetHub"); HUB.paired = false; toast("This TV forgot LocalHub"); }
  savePrefs();
  applyLook();
  if (it.key === "zone") tick();
  $("#keys").hidden = NATIVE || !prefs.help;
  const keep = ITEMS[S.i]?.id;
  loadItems();
  S.i = Math.max(0, ITEMS.findIndex((x) => x.id === keep));
  renderGrid();
  armSaver();
  renderSettings();
}

/* the hub's alert */
let modalDone = null;
function openModal(title, hint, value, onDone) {
  $("#modalTitle").textContent = title;
  $("#modalHint").textContent = hint || "";
  $("#modalInput").value = value || "";
  $("#modal").classList.add("on");
  S.modalFrom = S.overlay;
  S.overlay = "modal";
  modalDone = onDone;
  setTimeout(() => { $("#modalInput").focus(); native("setTyping", true); }, 60);
}
function closeModal(done) {
  const fn = modalDone;
  const v = $("#modalInput").value;
  $("#modal").classList.remove("on");
  $("#modalInput").blur();
  native("setTyping", false);
  modalDone = null;
  S.overlay = S.modalFrom || null;
  if (S.overlay === "settings") renderSettings();
  if (done && fn) fn(v);
}
$("#modalCancel").addEventListener("click", () => closeModal(false));
$("#modalSave").addEventListener("click", () => closeModal(true));
$("#modalInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); closeModal(true); }
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeModal(false); }
});

let toastTimer = 0;
function toast(msg, ms = msg.length > 70 ? 5200 : 2400) {
  const n = $("#toast");
  n.textContent = msg;
  n.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => n.classList.remove("on"), ms);
}

/* ── clock + screensaver ───────────────────────────────────────────────── */
function clockParts(d) {
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  if (prefs.clock === "24-hour") return { hm: `${String(h).padStart(2, "0")}:${m}`, ap: "" };
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return { hm: `${h}:${m}`, ap };
}
const clockText = (d) => { const p = clockParts(d); return p.ap ? `${p.hm} ${p.ap}` : p.hm; };
// The clocks show the computer's time zone unless Settings says the TV's own (the hub says which it is).
const applyZone = () => Clock.setZone(prefs.zone === "The TV’s own" ? "" : window.HUB_CONF?.tz || "");
function tick() {
  applyZone();
  const d = Clock.now();
  const when = $(".when"), hc = prefs.homeClock || "Time and date";
  when.classList.toggle("time-only", hc === "Time");
  when.classList.toggle("off", hc === "Off");
  paintClock(d);
  if (S.overlay === "saver") paintSaverHud();
  if (S.shelfId === "hub" && !S.overlay) $("#shelfBody").innerHTML = hubShelfHTML();
}
// How it looks is the hub's (data.clock): the same on every screen.
const CLOCK = () => Clock.of(BOARD.D.board?.data?.clock || SBOARD.D.board?.data?.clock);
function paintClock(d = Clock.now()) {
  const c = CLOCK();
  // As on the computer: as wide as there is room for left of the widgets (34 px clear of them), and above the app's name.
  const g = $("#homeW .wg")?.getBoundingClientRect(), at = $("#clock").getBoundingClientRect(), k = Number(getComputedStyle(document.documentElement).getPropertyValue("--k")) || 1;
  const maxW = g?.width ? Math.max(300, Math.round((g.left - at.left) / k - 34)) : 690;
  Clock.paint($("#clock"), prefs.homeClock === "Time" ? { ...c, date: "off" } : c, { now: d, h24: prefs.clock === "24-hour", scale: c.size / 100, maxW, maxH: 400 });
}
setInterval(() => { if (document.hidden || !CLOCK().secs) return; if (S.overlay === "saver") paintSaverClock(); else if (!S.overlay && S.view === "home") paintClock(); }, 1000);
const CLOCK_SET = { clockStyle: ["style", Clock.STYLES], clockFont: ["font", Clock.FONTS], clockColor: ["color", { "#ffffff": "White", "#ffd60a": "Yellow", "#ff9f0a": "Orange", "#ff453a": "Red", "#ff375f": "Pink", "#bf5af2": "Purple", "#0a84ff": "Blue", "#64d2ff": "Light blue", "#30d158": "Green" }], clockSize: ["size", { 60: "Small", 100: "Medium", 140: "Large", 180: "Extra large" }], clockDate: ["date", Clock.DATES] };
const clockVal = (id) => { const [k, o] = CLOCK_SET[id], v = o[CLOCK()[k]]; return Array.isArray(v) ? v[0] : v || "Custom"; };
async function cycleClock(id) {
  if (!IN_HUB) return toast("Pair this TV with LocalHub first");
  const [k, o] = CLOCK_SET[id], l = Object.keys(o), cur = CLOCK(), v = l[(l.indexOf(String(cur[k])) + 1) % l.length], kept = Object.fromEntries(Object.entries({ ...cur, [k]: k === "size" ? Number(v) : v, ...(k === "size" ? { saver: Number(v) } : {}) }).filter(([x, y]) => y !== Clock.DEF[x]));
  if (!(await BOARD.data({ clock: Object.keys(kept).length ? kept : null }))) toast("LocalHub didn't answer");
  paintClock();
  renderSettings();
}
let saverTimer = 0;
function armSaver() {
  clearTimeout(saverTimer);
  if (PREVIEW) return;
  const mins = parseInt(prefs.saver, 10);
  if (!mins || S.overlay === "saver") return;
  if (document.hidden) return; // another app is on screen: no screensaver behind it
  saverTimer = setTimeout(() => { if (!S.overlay && S.zone !== "bar" && !document.hidden) startSaver(); }, mins * 60000);
  // 15 s before it starts, its first photo is fetched and decoded, so starting doesn't stop to decode it (~170 ms).
  clearTimeout(armSaver.warm);
  armSaver.warm = setTimeout(async () => {
    if (S.overlay || document.hidden) return;
    if (!SAVER.photos.length || Date.now() - SAVER.at > SAVER_STALE) await loadSaverPhotos();
    preloadNext();
    SAVER.preload?.decode?.().catch(() => {});
  }, Math.max(0, mins * 60000 - 15000));
}

/* The screensaver: photos from the library chosen in LocalHub (tv.saver: the hub's wallpapers, this
   computer's Pictures or iCloud Photos, or a folder; tv-saver.mjs serves them), one after another with a
   slow crossfade and, unless it's set to Fade or the glass is Light, a slow Ken Burns move. The next
   photo is loaded before its turn. Over them, bottom left like tvOS: the time, the date and the widgets
   picked for it, as glass cards. With no hub, or a library that is empty or fails, the wallpapers show. */
const SAVER_DEFAULT = { source: "wallpapers", folder: "", interval: 12, shuffle: true, motion: "kenburns", widgets: ["clock", "date"] };
const SAVER_SOURCES = { wallpapers: "Wallpapers", pictures: "Pictures", icloud: "iCloud Photos", folder: "Folder" };
// Without LocalHub: the TV's own photos, at its 1920x1080.
const SAVER_WALLS = Object.keys(TV_PHOTOS).map((id) => ({ id: `wall-${id}`, url: `./photos/saver/${id}.jpg` }));
const SAVER_FADE = 1800;
const SAVER_STALE = 5 * 60e3;
// Ken Burns: where a photo starts and ends. Slow, and never far enough to show an edge.
const KB = [
  ["scale(1.03) translate3d(0,0,0)", "scale(1.16) translate3d(-2.5%,-1.5%,0)"],
  ["scale(1.16) translate3d(2.5%,1.5%,0)", "scale(1.04) translate3d(0,0,0)"],
  ["scale(1.05) translate3d(2%,-1.5%,0)", "scale(1.17) translate3d(-2%,1.5%,0)"],
  ["scale(1.15) translate3d(-2.5%,1%,0)", "scale(1.04) translate3d(1.5%,-1%,0)"],
];
const SAVER = { photos: [], source: null, at: 0, loading: null, order: [], last: -1, gen: 0, timer: 0, front: null, fails: 0, preload: null };
const saverSettings = () => ({ ...SAVER_DEFAULT, ...(SETTINGS?.tv?.saver || {}) });

const saverLayers = () => [$("#saverA"), $("#saverB")];

function loadSaverPhotos(force) {
  if (SAVER.loading && !force) return SAVER.loading;
  SAVER.loading = (async () => {
    let photos = [], source = null;
    if (IN_HUB) {
      try {
        const r = await fetch(`/api/tv/saver${force ? "?refresh=1" : ""}`, { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json();
        photos = (Array.isArray(j.photos) ? j.photos : []).filter((p) => p && typeof p.url === "string");
        source = j.source || null;
      } catch {
        source = { id: saverSettings().source, label: SAVER_SOURCES[saverSettings().source], ok: false, error: "LocalHub didn’t answer, so the wallpapers show.", fallback: true };
      }
    }
    SAVER.photos = photos.length ? photos : SAVER_WALLS;
    SAVER.source = source || { id: "wallpapers", label: "Wallpapers", ok: true, count: SAVER_WALLS.length };
    SAVER.at = Date.now();
    SAVER.order = [];
    SAVER.fails = 0;
  })().finally(() => { SAVER.loading = null; });
  return SAVER.loading;
}

// Shuffled, a whole round before any photo comes back, and never the same one twice in a row.
function dealSaver() {
  const ids = SAVER.photos.map((_, i) => i);
  if (saverSettings().shuffle) {
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    if (ids.length > 1 && ids[0] === SAVER.last) ids.push(ids.shift());
  }
  SAVER.order = ids;
}
function takePhoto() {
  if (!SAVER.order.length) dealSaver();
  SAVER.last = SAVER.order.shift() ?? -1;
  return SAVER.photos[SAVER.last];
}
function preloadNext() {
  if (!SAVER.order.length) dealSaver();
  const next = SAVER.photos[SAVER.order[0]];
  if (!next) return;
  SAVER.preload = new Image();
  SAVER.preload.decoding = "async";
  SAVER.preload.src = next.url;
}

async function showNextPhoto(gen) {
  if (gen !== SAVER.gen) return;
  clearTimeout(SAVER.timer);
  const set = saverSettings();
  const photo = takePhoto();
  if (!photo) return;
  const [a, b] = saverLayers();
  const layer = SAVER.front === a ? b : a;
  const img = layer.querySelector("img");
  img.style.animation = "none";
  img.src = photo.url;
  try {
    await img.decode();
  } catch {
    // A photo that won't load (gone, or a format this TV can't draw) is skipped. If many fail, the wallpapers take over.
    if (gen !== SAVER.gen) return;
    if (++SAVER.fails >= 6 && SAVER.photos !== SAVER_WALLS) { SAVER.photos = SAVER_WALLS; SAVER.order = []; SAVER.fails = 0; }
    SAVER.timer = setTimeout(() => showNextPhoto(gen), 400);
    return;
  }
  if (gen !== SAVER.gen) return;
  SAVER.fails = 0;
  const lite = document.documentElement.classList.contains("lite");
  // A tall photo (a phone's) shows whole, over a soft, dim copy of itself, instead of losing its top and bottom.
  const tall = img.naturalWidth > 0 && img.naturalWidth / img.naturalHeight < 1.2;
  layer.classList.toggle("tall", tall);
  layer.querySelector(".bd").style.backgroundImage = tall && !lite ? `url("${photo.url.replace(/["\\]/g, "")}")` : "";
  void img.offsetWidth; // restart the move
  if (set.motion === "kenburns" && !lite) {
    const [from, to] = KB[Math.floor(Math.random() * KB.length)];
    img.style.setProperty("--kb-from", from);
    img.style.setProperty("--kb-to", to);
    img.style.animation = `saverKB ${set.interval * 1000 + SAVER_FADE * 2}ms linear both`;
  } else {
    img.style.animation = "";
  }
  const old = SAVER.front;
  saverLayers().forEach((l) => l.classList.remove("was"));
  if (old) { old.classList.remove("on"); old.classList.add("was"); }
  layer.classList.add("on");
  SAVER.front = layer;
  // The old photo stays under the new one until the fade is done, then lets go of its image.
  setTimeout(() => { if (old && !old.classList.contains("on")) { old.classList.remove("was"); old.querySelector("img").style.animation = "none"; } }, SAVER_FADE + 100);
  if (SAVER.photos.length > 1) {
    preloadNext();
    SAVER.timer = setTimeout(() => showNextPhoto(gen), set.interval * 1000);
  }
}

function paintSaverHud() {
  const on = saverSettings().widgets.includes("clock");
  // Home's widgets, in the right half as on Home.
  const cards = SBOARD.ready() ? SBOARD.html() : boardHTML();
  const html = `${cards ? '<div class="saver-cards"><div class="wg"></div></div>' : ""}${on ? '<div class="saver-when"></div>' : ""}`;
  const hud = $("#saverHud");
  if (hud._html !== html) hud.innerHTML = hud._html = html;
  if (cards) Wg.put(hud.querySelector(".wg"), cards);
  paintSaverClock();
  Panel.syncPlayer(hud, MEDIA);
}
function paintSaverClock() {
  const box = $("#saverHud .saver-when"), c = CLOCK(), w = saverSettings().widgets;
  if (box) Clock.paint(box, w.includes("date") ? c : { ...c, date: "off" }, { h24: prefs.clock === "24-hour", scale: c.saver / 100, maxW: 780, maxH: 860 });
}
// A library that couldn't be used says so for a few seconds, then the wallpapers carry on alone.
function paintSaverNote() {
  const n = $("#saverNote"), src = SAVER.source;
  clearTimeout(paintSaverNote.t);
  n.textContent = src?.fallback && src.error ? src.error : "";
  n.classList.toggle("on", !!n.textContent);
  if (n.textContent) paintSaverNote.t = setTimeout(() => n.classList.remove("on"), 9000);
}

async function startSaver() {
  tick();
  const gen = ++SAVER.gen;
  $("#saver").classList.add("on");
  setOverlay("saver");
  paintSaverHud();
  if (!SAVER.photos.length || Date.now() - SAVER.at > SAVER_STALE) await loadSaverPhotos();
  if (gen !== SAVER.gen) return;
  paintSaverNote();
  showNextPhoto(gen);
}
function stopSaver() {
  SAVER.gen++;
  clearTimeout(SAVER.timer);
  $("#saver").classList.remove("on");
  $("#saverNote").classList.remove("on");
  setOverlay(null);
  armSaver();
  // Once it has faded away, nothing keeps moving or holds a photo.
  const gen = SAVER.gen;
  setTimeout(() => {
    if (gen !== SAVER.gen) return;
    saverLayers().forEach((l) => { l.classList.remove("on", "was", "tall"); const img = l.querySelector("img"); img.style.animation = "none"; img.removeAttribute("src"); l.querySelector(".bd").style.backgroundImage = ""; });
    SAVER.front = null;
  }, 1500);
}
// The hub's tv.saver changed (here, in the hub's editor, or on another TV): new photos, motion and widgets.
function saverSettingsChanged() {
  SAVER.at = 0;
  if (PREVIEW) return;
  loadSaverPhotos(true).then(() => {
    if (S.overlay === "saver") { const gen = ++SAVER.gen; paintSaverHud(); paintSaverNote(); showNextPhoto(gen); }
    if (S.overlay === "settings") renderSettings();
  });
}

// Settings › Screensaver photos: which library, and how it's doing.
function saverSourceName() {
  const set = saverSettings();
  return set.source === "folder" && set.folder ? set.folder.split(/[\\/]/).filter(Boolean).pop() || "Folder" : SAVER_SOURCES[set.source] || "Wallpapers";
}
function saverSourceNote() {
  const src = SAVER.source;
  if (!src || src.id !== saverSettings().source) return "Wallpapers, Pictures, iCloud Photos, or a folder chosen in LocalHub";
  if (src.fallback) return "Not available here, so the wallpapers show";
  const n = Number(src.count) || SAVER.photos.length;
  return `${n.toLocaleString()} photo${n === 1 ? "" : "s"}${src.truncated ? " (the first ones)" : ""}`;
}
async function cycleSaverSource() {
  const set = saverSettings();
  const order = ["wallpapers", "pictures", "icloud", ...(set.folder ? ["folder"] : [])];
  const source = order[(order.indexOf(set.source) + 1) % order.length];
  // Shown at once; the hub's answer settles it.
  SETTINGS = { ...(SETTINGS || {}), tv: { ...(SETTINGS?.tv || {}), saver: { ...set, source } } };
  SAVER.source = null;
  renderSettings();
  try {
    const r = await fetch("/api/hub/settings", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ tv: { saver: { source } } }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `LocalHub answered ${r.status}`);
    SETTINGS = j;
    await loadSaverPhotos(true);
    const src = SAVER.source;
    toast(src?.fallback ? src.error || `${saverSourceName()} isn’t available here` : `Screensaver: ${saverSourceName()}, ${saverSourceNote()}`);
  } catch (err) {
    SETTINGS = { ...(SETTINGS || {}), tv: { ...(SETTINGS?.tv || {}), saver: set } };
    toast(`Couldn’t change the screensaver: ${err.message}`);
  }
  if (S.overlay === "settings") renderSettings();
}

/* ── voice ─────────────────────────────────────────────────────────────────
   The mic is the hub chat's own (tabs/chat.js): with nothing typed, its send button is a mic, on
   the laptop and on the TV alike. On a laptop it uses the browser's mic and voice. On a TV this
   page lends it the TV's microphone and voice through window.HubVoice, and Whisper on the laptop
   writes it down either way. ⏯, Space and "Ask LocalHub" all press that same button. */

let reqSeq = 0;
const pending = new Map();
const MIC = { wait: null };

/* The assistant's voice: Kokoro (an open voice model, the one Quartzi speaks with), on the laptop (tv/tts.py via
   /api/tv/speak). Each sentence is fetched and played in turn while the next is being made, so the first words come
   fast. If the laptop can't (no model, no hub), the TV's own voice says it instead. */
const VOICE = {
  queue: [], playing: false, gen: 0, audio: null, ahead: null,
  name: () => ({ Heart: "af_heart", Bella: "af_bella", Nicole: "af_nicole", Michael: "am_michael", Fenrir: "am_fenrir", Emma: "bf_emma", George: "bm_george" })[prefs.ttsVoice] || "af_heart",
  fetch(text) {
    return fetch("/api/tv/speak", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ text, voice: this.name() }) })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))));
  },
  say(text) {
    const parts = (String(text || "").replace(/\s+/g, " ").match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || []).map((p) => p.trim()).filter(Boolean);
    // Starting from silence, a long first sentence is split at its first clause: the first sound comes sooner.
    if (!this.playing && !this.queue.length && parts[0] && parts[0].length > 70) {
      const m = /^(.{24,}?[,;:—–])\s+(.+)$/.exec(parts[0]);
      if (m) parts.splice(0, 1, m[1], m[2]);
    }
    for (const p of parts) this.queue.push(p);
    if (!this.playing) this.next(this.gen);
  },
  async next(gen) {
    if (gen !== this.gen) return;
    const text = this.queue.shift();
    if (!text) { this.playing = false; return; }
    this.playing = true;
    const blob = this.ahead?.text === text ? this.ahead.p : this.fetch(text);
    this.ahead = null;
    // The next sentence is made while this one plays.
    if (this.queue[0]) this.ahead = { text: this.queue[0], p: this.fetch(this.queue[0]) };
    let b;
    try { b = await blob; } catch { if (gen === this.gen) { native("speak", text); this.next(gen); } return; }
    if (gen !== this.gen) return;
    const url = URL.createObjectURL(b);
    const a = (this.audio = new Audio(url));
    const done = () => { URL.revokeObjectURL(url); if (this.audio === a) this.audio = null; this.next(gen); };
    a.onended = done;
    a.onerror = done;
    a.play().catch(done);
  },
  hush() {
    this.gen++;
    this.queue = [];
    this.ahead = null;
    this.playing = false;
    try { this.audio?.pause(); } catch { /* fine */ }
    this.audio = null;
    native("stopSpeaking");
  },
};

/* "Read answers aloud" (Settings), for tabs/chat.js: "After voice" speaks a reply when the question was
   spoken, "Always" speaks every reply, "Off" never speaks. */
window.HubSpeech = { mode: () => speakMode() };

if (NATIVE) {
  window.HubVoice = {
    // Resolves with what was said ("" when nothing was), rejects when the TV has no mic it can use.
    listen({ onLevel, onWorking } = {}) {
      // A Fire TV Stick opens a recorder that never delivers a frame (the remote's mic belongs to Alexa), and the
      // read blocks. No level within 2.5 s means no mic: say so once, and don't try again this session.
      const NO_MIC = "This TV has no microphone LocalHub can use. Press OK on the box, then hold the remote's mic button to dictate";
      // Known to have none (this TV said so before): straight to the remote's dictation, no 2.5 s wait.
      const dictate = (msg) => Object.assign(new Error(msg), { dictate: true });
      if (MIC.none || prefs.noMic) return Promise.reject(dictate(`${NO_MIC}.`));
      return new Promise((resolve, reject) => {
        const dog = setTimeout(() => {
          if (MIC.wait?.dog !== dog) return;
          MIC.none = true;
          prefs.noMic = true;
          savePrefs();
          MIC.wait = null;
          native("cancelListening");
          reject(dictate(`${NO_MIC}, or say “Alexa, ask local hub …”.`));
        }, 2500);
        const heard = (v) => { clearTimeout(dog); onLevel?.(v); };
        MIC.wait = { resolve, reject, onLevel: heard, onWorking, dog };
        native("startListening");
      });
    },
    stop() { native("stopListening"); },
    cancel() { native("cancelListening"); MIC.wait?.resolve(""); MIC.wait = null; },
    speak(text) { if (speakMode() !== "Off") VOICE.say(text); },
    hush() { VOICE.hush(); },
  };
} else if (IN_HUB) {
  // A laptop or iPad: the same voice (speech only; listening stays the browser's).
  window.HubVoice = { speak: (text) => VOICE.say(text), hush: () => VOICE.hush() };
}

// The TV's mic finished a clip: Java holds it and sends it to the hub's Whisper itself.
async function nativeClipReady() {
  const w = MIC.wait;
  if (!w) return;
  w.onWorking?.();
  const res = await new Promise((resolve) => {
    const id = `t${++reqSeq}`;
    let body = "";
    pending.set(id, { line: (l) => { body += l; }, end: (e) => resolve({ status: e.status, json: safeJson(body, {}) || {}, error: e.error }) });
    native("transcribe", id);
  });
  MIC.wait = null;
  if (res.status !== 200 || !res.json.ok) return w.reject(new Error(res.json.error || res.error || "Couldn't write that down."));
  w.resolve(String(res.json.text || ""));
}

function startVoice() {
  if (!window.HubChat?.voice) { toast(NATIVE ? "Pair this TV with LocalHub first" : "Open this from LocalHub to talk to it"); return; }
  if (S.overlay === "cc") closeCC();
  if (S.overlay === "settings") closeSettings();
  window.HubChat.voice();
}


/* "Open Netflix" and friends happen right here, typed or said; everything else goes to the hub. */
function quickIntent(text) {
  const t = text.toLowerCase().replace(/[.,!?]+/g, " ").replace(/\b(please|thanks|thank you|for me|now)\b/g, " ").replace(/\s+/g, " ").trim();
  const open = t.match(/^(?:hey\s+|ok\s+)?(?:can you\s+|could you\s+)?(?:open|launch|start|play|put on|go to|switch to|show me)\s+(?:the\s+|my\s+)?(.+?)(?:\s+app)?(?:\s+on (?:the )?tv)?$/);
  if (open) {
    const what = open[1];
    const input = INPUTS.find((i) => i.name.toLowerCase().includes(what) || (i.sub || "").toLowerCase().replace(/\s/g, "") === what.replace(/\s/g, ""));
    if (input) return { type: "input", input };
    const app = findApp(what);
    if (app) return { type: "launch", app };
    if (/^(settings|tv settings)$/.test(what)) return { type: "settings" };
  }
  if (/^(?:go )?home$/.test(t)) return { type: "home" };
  if (/screen ?saver/.test(t)) return { type: "saver" };
  if (/^(?:go to )?sleep$|turn (?:the )?tv off/.test(t)) return { type: "sleep" };
  return null;
}
function findApp(name) {
  const n = String(name).toLowerCase().replace(/[^a-z0-9+]/g, "");
  if (!n) return null;
  const key = (a) => a.name.toLowerCase().replace(/[^a-z0-9+]/g, "");
  return APPS.find((a) => key(a) === n) || APPS.find((a) => key(a).startsWith(n)) || APPS.find((a) => key(a).includes(n)) || APPS.find((a) => (a.pkg || "").toLowerCase().includes(n));
}
function runIntent(intent) {
  if (intent.type === "launch") {
    say(`Opening ${intent.app.name}.`);
    if (nativeWeb(intent.app) || (IN_HUB && (intent.app.stream || intent.app.kind === "site") && Stream.engineFor(intent.app))) return openInStream(intent.app);
    return launch(intent.app, () => openApp(intent.app));
  }
  if (intent.type === "input") {
    say(`Switching to ${intent.input.name}.`);
    return launch({ ...intent.input, kind: "input" }, () => (NATIVE ? native("switchInput", intent.input.id) : true), `Switching to ${intent.input.name}`);
  }
  if (intent.type === "home") { S.zone = "grid"; S.i = 0; return applyFocus(); }
  if (intent.type === "settings") return openSettings();
  if (intent.type === "saver") return startSaver();
  if (intent.type === "sleep") return sleepNow();
}
// Every message the hub chat is about to send comes here first: TV commands run on the spot.
window.HubChatHooks = {
  intercept(text) {
    const intent = quickIntent(text);
    if (!intent) return false;
    leaveBar();
    runIntent(intent);
    // An app it opened goes into the chat as a card (OK on it opens it again).
    return intent.type === "launch" ? { app: { id: intent.app.id, name: intent.app.name } } : true;
  },
};

const plain = (t) => t.replace(/`[^`]*`/g, "").replace(/https?:\/\/\S+/g, "").replace(/[*_#>|]/g, "").replace(/\s+\n/g, "\n");
function say(text) {
  if (!text || speakMode() === "Off") return;
  if (window.HubChat?.say) return window.HubChat.say(text);
  if (IN_HUB) return VOICE.say(text);
  if (NATIVE) return native("speak", text);
  if ("speechSynthesis" in window) speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}


/* ── laptop → TV commands: Alexa, the agent's tv_control tool ──────────── */
// The app names for the desktop app's tray menu (Open an app). A laptop's TV page has no apps of its own to tell.
let reported = "";
function reportApps() {
  if (!NATIVE || !IN_HUB || PREVIEW) return;
  const body = JSON.stringify({ apps: APPS.map((a) => a.name), names: Object.fromEntries(APPS.filter((a) => a.pkg).map((a) => [a.pkg, a.name])) });
  if (body === reported) return;
  reported = body;
  fetch("/api/tv/apps", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body }).then((r) => { if (!r.ok) reported = ""; }).catch(() => { reported = ""; });
}
function setVolume(pct) {
  const v = volState();
  if (!NATIVE || v.fixed || !v.max) return;
  const want = Math.round((clamp(Number(pct) || 0, 0, 100) / 100) * v.max);
  for (let i = v.level; i !== want && !volStuck; i += Math.sign(want - i)) volStep(Math.sign(want - i));
}
function reportState() {
  if (!NATIVE || !IN_HUB) return;
  readMedia();
  const v = volState();
  const { title, artist, app, playing, art } = MEDIA;
  const state = { inputs: INPUTS.map(({ id, name, sub }) => ({ id, name, sub })), brightness: brightness(), volume: v.max && !v.fixed ? Math.round((v.level / v.max) * 100) : null, media: { title, artist, app, playing: !!playing, art } };
  fetch("/api/tv/state", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify(state) }).catch(() => {});
}
let commandLoop = false;
async function startCommandLoop() {
  if (commandLoop || !IN_HUB) return;
  commandLoop = true;
  // The computer's sound was coming here: carry on.
  if (NATIVE) fetch("/api/tv/audio/state", { cache: "no-store" }).then((r) => r.json()).then((a) => { if (a.to === "tv" || a.to === "both") native("playAudio", true); }).catch(() => {});
  let after = null;
  while (commandLoop) {
    try {
      const r = await fetch(after == null ? `/api/tv/next${NATIVE ? "?tv=1" : ""}` : `/api/tv/next?after=${after}&wait=25${NATIVE ? "&tv=1" : ""}`, { cache: "no-store" });
      if (r.status === 200) {
        const got = await r.json();
        if (typeof got.seq === "number") after = got.seq;
        if (got.command) runCommand(got.command);
      } else if (r.status !== 204) await wait(r.status === 401 || r.status === 403 ? 15000 : 3000);
    } catch { await wait(5000); }
  }
}
const TYPE_WAIT = [];
function runCommand(cmd) {
  if (!cmd || typeof cmd !== "object") return;
  if (cmd.type === "listen") return heardMic(cmd);
  // Controls on the computer: what the TV is doing, and the same controls, without leaving what's on screen.
  if (cmd.type === "state") return reportState();
  if (cmd.type === "mirror") return Mirror.watch(cmd.on);
  if (cmd.type === "audio") return native("playAudio", !!cmd.on);
  if (cmd.type === "key") { cmd.name === "home" && document.hidden ? (native("toFront"), window.haven.home()) : handleKey(cmd.name); return Mirror.soon(); }
  if (cmd.type === "tap") { Mirror.tap(cmd.x, cmd.y); return Mirror.soon(); }
  if (cmd.type === "type") {
    const bare = !String(cmd.text || "").replace(/[\b\n]/g, "");
    if (!Mirror.type(cmd.text) && !bare) {
      if (S.overlay === "saver") stopSaver();
      if (!S.overlay && S.view === "home") { openSearch(); TYPE_WAIT.push(cmd.text); clearTimeout(TYPE_WAIT.t); TYPE_WAIT.t = setTimeout(() => { const l = TYPE_WAIT.splice(0).join(""); if (!Mirror.type(l)) toast("Open a text box first"); Mirror.soon(); }, 350); }
      else toast("Open a text box first");
    }
    return Mirror.soon();
  }
  if (cmd.type === "media" && cmd.action === "seek") { native("media", `seek:${Number(cmd.value) || 0}`); return setTimeout(() => { readMedia(); reportState(); }, 500); }
  if (cmd.type === "media") { mediaDo(cmd.action); return void setTimeout(reportState, 700); }
  if (cmd.type === "brightness") { setBrightness(cmd.value); if (S.overlay === "wpanel") paintWpanel(); return reportState(); }
  if (cmd.type === "volume") { setVolume(cmd.value); if (S.overlay === "wpanel") paintWpanel(); return reportState(); }
  // Behind another app (Netflix is up): LocalHub comes forward first.
  if (NATIVE && document.hidden && ["home", "launch", "open", "saver"].includes(cmd.type)) native("toFront");
  if (S.overlay === "saver") stopSaver();
  if (S.overlay === "cc") closeCC();
  if (S.overlay === "settings") closeSettings();
  if (S.overlay === "stream" && cmd.type !== "say" && cmd.type !== "answer") Stream.close();
  if (cmd.type === "launch") { const app = findApp(cmd.app); return app ? runIntent({ type: "launch", app }) : toast(`No app called “${cmd.app}” here`); }
  if (cmd.type === "input") {
    const want = String(cmd.name || "").toLowerCase();
    const input = INPUTS.find((i) => i.id === cmd.id || i.name.toLowerCase().includes(want) || (i.sub || "").toLowerCase().includes(want));
    return input ? runIntent({ type: "input", input }) : toast("That input isn't here");
  }
  if (cmd.type === "open") {
    let host = "";
    try { host = new URL(cmd.url).hostname.replace(/^www\./, ""); } catch { return; }
    return openInStream({ id: `url:${cmd.url}`, name: host, url: cmd.url, kind: "site", bg: "#26272d", fg: "#ffffff", letter: host.slice(0, 1).toUpperCase() });
  }
  if (cmd.type === "home") { if (S.view && S.view !== "home") showView("home"); return runIntent({ type: "home" }); }
  if (cmd.type === "saver") return startSaver();
  if (cmd.type === "sleep") return sleepNow();
  if (cmd.type === "say") return say(String(cmd.text || ""));
  if (cmd.type === "answer") {
    toast(cmd.heard ? `“${cmd.heard}”` : "From LocalHub");
    if (cmd.speak !== false) say(plain(String(cmd.text || "")));
  }
}

/* ── "Hey LocalHub": the laptop's mic heard it (tv/listen.py) ──────────── */
// wake: the Assistant comes up listening (over anything, LocalHub to the front), with a soft chime. working: the
// request ended and is being turned into words. heard: it's asked. off: it wasn't the phrase after all.
function heardMic(cmd) {
  if (!Assistant) return;
  if (cmd.tv && !NATIVE) return; // a TV is on: it answers, not this laptop's TV page
  if (cmd.stage === "wake" || cmd.stage === "again") {
    if (S.overlay === "saver") stopSaver();
    if (S.overlay === "cc") closeCC();
    if (S.overlay === "settings") closeSettings();
    if (S.overlay === "stream") Stream.close();
    if (NATIVE && document.hidden) native("toFront");
    VOICE.hush();
    if (S.zone === "rail") closeRail();
    if (LOCK.locked("assistant") && Date.now() - (OPENED.assistant || 0) >= lockSpan()) showView("assistant");
    else Hey.open();
    chime();
    return Assistant.hearing("rec");
  }
  if (cmd.stage === "working") { Hey.stage("wait"); return Assistant.hearing("wait"); }
  if (cmd.stage === "off") { Hey.close(1200, "Didn’t catch that"); return Assistant.hearing("idle"); }
  if (cmd.stage === "heard") { Hey.heard(String(cmd.text || "")); return Assistant.heard(String(cmd.text || "")); }
}
// Talking to it, over whatever is on the screen: what it hears, then its answer, along the bottom. Back puts it away, OK opens the chat.
const Hey = {
  el: null, t: 0, poll: 0, asked: 0, was: null,
  on: false,
  open() {
    if (S.view === "assistant" && !S.overlay) return;
    this.el ??= document.body.appendChild(Object.assign(document.createElement("div"), { id: "hey" }));
    clearTimeout(this.t);
    clearInterval(this.poll);
    this.on = true;
    this.el.innerHTML = `<div class="hey-in"><i class="hey-w"><b></b><b></b><b></b><b></b><b></b></i><div><strong>Listening…</strong><p></p></div></div>`;
    this.stage("rec");
    requestAnimationFrame(() => this.el.classList.add("on"));
    this.t = setTimeout(() => this.close(), 20_000);
  },
  stage(s) { if (!this.on) return; this.el.dataset.s = s; if (s === "wait") this.el.querySelector("strong").textContent = "One moment…"; },
  heard(text) {
    if (!this.on) return;
    clearTimeout(this.t);
    if (!text.trim()) return this.close(1500, "Didn’t catch that");
    this.stage("wait");
    this.el.querySelector("strong").textContent = `“${text}”`;
    const p = this.el.querySelector("p"), before = [...document.querySelectorAll("#assistantView .as-bot")].at(-1);
    this.asked = Date.now();
    let idle = 0;
    this.poll = setInterval(() => {
      const last = [...document.querySelectorAll("#assistantView .as-bot")].at(-1), st = Assistant?.state?.() || {};
      // It needs a yes: its own screen has the buttons.
      if (document.querySelector("#assistantView .as-confirm:not(.done) button:not([disabled])") && st.busy) { this.close(); return showView("assistant"); }
      if (last && last !== before) { const s = last.textContent.trim(); if (p.textContent !== s) { p.textContent = s; p.scrollTop = p.scrollHeight; this.stage("say"); } }
      idle = st.busy ? 0 : idle + 300;
      // Long enough to read, or to be read out.
      const words = p.textContent.split(/\s+/).length;
      if (!st.busy && (idle > Math.min(45_000, 3500 + words * 340)) && !VOICE.audio) this.close();
      if (Date.now() - this.asked > 180_000) this.close();
    }, 300);
  },
  close(wait = 0, msg = "") {
    if (!this.on) return;
    clearTimeout(this.t);
    clearInterval(this.poll);
    if (msg) this.el.querySelector("strong").textContent = msg;
    if (wait) { this.t = setTimeout(() => this.close(), wait); return; }
    this.on = false;
    this.el.classList.remove("on");
  },
  key(name) {
    if (!this.on) return false;
    if (name === "back") { VOICE.hush(); Assistant?.hearing("idle"); this.close(); return true; }
    if (name === "enter" && this.el.dataset.s !== "rec") { this.close(); showView("assistant"); return true; }
    return false;
  },
};
let chimeCtx = null;
function chime() {
  try {
    chimeCtx = chimeCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = chimeCtx.currentTime;
    [[660, 0], [990, 0.09]].forEach(([f, at]) => {
      const o = chimeCtx.createOscillator(), g = chimeCtx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0, t + at);
      g.gain.linearRampToValueAtTime(0.12, t + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.28);
      o.connect(g).connect(chimeCtx.destination);
      o.start(t + at); o.stop(t + at + 0.3);
    });
  } catch { /* no sound here */ }
}

/* ── pairing (the TV app, before it can reach the hub) ─────────────────── */
function openPairing() {
  if (!NATIVE) return toast("Open http://localhost:3100/tv/ on the computer running LocalHub");
  if (!HUB.url) { native("findHub"); HUB.searching = true; toast("Looking for LocalHub on this network…"); return; }
  openModal("Pair this TV", "On the laptop, open localhost:3100/pair/new and type the code it shows.", "", (code) => native("pair", code.trim()));
}
async function probeNative() {
  if (!NATIVE) return;
  const st = safeJson(native("status"), {});
  HUB.url = st.hub || "";
  HUB.paired = Boolean(st.paired);
  HUB.name = st.hubName || HUB.name;
  if (!IN_HUB && HUB.paired && HUB.url) native("openHub");
  if (!HUB.url && !HUB.searching) { HUB.searching = true; native("findHub"); }
  paintChip();
}
/* ── Java → page ───────────────────────────────────────────────────────── */
// Back from an app, the TV redraws the whole home screen (about a second of slow frames on a Fire TV Stick). The
// Home cover stays up until eight frames in a row come quickly (2.3 s at most), then goes: the screen appears finished.
function whenDrawn() {
  if (!NATIVE) return;
  const t0 = performance.now();
  let last = t0, quick = 0;
  const step = (now) => {
    quick = now - last < 25 ? quick + 1 : 0;
    last = now;
    if (quick >= 8 || now - t0 > 2300) return native("drawn");
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

window.haven = {
  key: (name) => handleKey(name),
  // The remote's Home: back to the first row of the home screen, with nothing open over it.
  home: () => {
    if (S.overlay === "saver") stopSaver();
    if (S.overlay === "launch") endLaunch();
    if (S.overlay === "stream" || Stream.isOpen?.()) Stream.close?.(); // whatever LocalHub thought was on top
    if (S.overlay === "hub") closeHub();
    if (S.overlay === "modal") closeModal(false);
    if (S.overlay === "settings") closeSettings();
    if (S.overlay === "cc") closeCC();
    closeRail();
    if (S.view !== "home") showView("home");
    if (S.favSelect) stopFavSelect();
    S.zone = hasFavs() ? "favs" : "grid";
    S.i = 0;
    S.f = favStart();
    S.favX = 0;
    S.lastF = S.lastI = null;
    applyFocus();
    paintHomeWidgets();
  },
  closeHub: () => closeHub(),
  resumed: () => { away_.now = true; endLaunch(); away_.now = false; whenDrawn(); },
  // A remote button pressed while another app was open (or one Fire TV would have taken): what it does is already chosen.
  button: (action) => {
    S.touched = true;
    if (LOCK.isOpen()) return;
    endLaunch();
    setTimeout(() => { if (S.overlay !== "remote" && !runButton(String(action)) && action === "menu") openRail(); }, S.overlay === "launch" ? 600 : 200);
  },
  // Until the first key press, the list filling in (the TV's apps arrive a moment after the page) keeps focus on
  // the first app; after it, focus stays on the app you were on.
  appsChanged: () => { const keep = S.touched ? ITEMS[S.i]?.id : null; loadItems(); S.i = Math.max(0, ITEMS.findIndex((x) => x.id === keep)); S.shelfId = null; renderGrid(); APPS_READY.resolve?.(); reportApps(); },
  onNative(evt) {
    if (!evt) return;
    if (evt.type === "hubLine") return pending.get(evt.id)?.line(evt.line);
    if (evt.type === "hubEnd") { const p = pending.get(evt.id); pending.delete(evt.id); return p?.end(evt); }
    if (evt.type === "level") return MIC.wait?.onLevel?.(evt.value);
    if (evt.type === "audio") return nativeClipReady();
    if (evt.type === "noSpeech") { MIC.wait?.resolve(""); MIC.wait = null; return; }
    if (evt.type === "launchFailed") { const app = APPS.find((a) => a.pkg === evt.pkg); toast(`${app?.name || "That app"} didn't start`); return endLaunch(); }
    if (evt.type === "micError") { const w = MIC.wait; MIC.wait = null; return w ? w.reject(new Error(`${evt.message || "No microphone here."} Or say “Alexa, ask local hub …”.`)) : toast(evt.message || "No microphone"); }
    if (evt.type === "hub") {
      HUB.searching = false;
      HUB.url = evt.url || "";
      HUB.paired = Boolean(evt.paired);
      HUB.name = evt.name || HUB.name;
      if (!HUB.url) toast("LocalHub isn't reachable on this network yet");
      if (S.overlay === "settings") renderSettings();
      return;
    }
    if (evt.type === "paired") {
      if (!evt.ok) { toast(evt.error || "That code didn't work"); return; }
      HUB.paired = true;
      HUB.name = evt.name || HUB.name;
      toast(`✓ Paired with ${HUB.name}`);
      return native("openHub");
    }
  },
};

/* ── keys: the remote (through Java), or a laptop's keyboard ───────────── */
const KEYMAP = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", Enter: "enter", Escape: "back", Backspace: "back", m: "menu", M: "menu", " ": "ai", MediaPlayPause: "ai", s: "saver", S: "saver", "?": "help" };

// Capture phase: tabs/chat.js keeps its own keys inside its shadow root, so this looks first.
document.addEventListener("keydown", (e) => {
  if (S.overlay === "hub") return;
  if (PREVIEW && !/^Arrow/.test(e.key)) return; // a preview moves, and nothing more
  armSaver();
  hidePointer();
  if (S.overlay === "saver") { e.preventDefault(); e.stopPropagation(); return stopSaver(); }
  if (document.activeElement === chatHost()) {
    const root = chatHost().shadowRoot;
    const box = root.activeElement;
    // "open netflix" typed in the hub's bar opens it here and now.
    if (e.key === "Enter" && !e.shiftKey && !S.sending && box?.matches?.(".bta, .fta")) {
      const intent = quickIntent(box.value || "");
      if (intent) {
        e.preventDefault();
        e.stopPropagation();
        box.value = "";
        box.dispatchEvent(new Event("input", { bubbles: true }));
        leaveBar();
        return runIntent(intent);
      }
      return;
    }
    const open = root.querySelector(".card.on, .full.on, .menu:not([hidden])");
    if ((e.key === "ArrowUp" && box?.matches?.(".bta") && !box.value && !root.querySelector(".full.on")) || (e.key === "Escape" && !open)) {
      e.preventDefault();
      e.stopPropagation();
      leaveBar();
      S.zone = "grid";
      applyFocus();
    } else if (e.key === "MediaPlayPause") {
      e.preventDefault();
      e.stopPropagation();
      handleKey("ai");
    }
    return;
  }
  // The assistant's field has the keyboard: letters, Space and Backspace are typing, but the remote's arrows,
  // OK, Back and ⏯ still drive the screen (it moves the caret itself), and Left at the field's edge opens the sidebar.
  if (S.view === "assistant" && e.target?.closest?.("#assistantView") && e.target.tagName === "INPUT") {
    const as = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", Enter: "enter", Escape: "back", MediaPlayPause: "ai" }[e.key];
    if (!as || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    return handleKey(as);
  }
  if (document.activeElement?.tagName === "INPUT") return;
  const name = KEYMAP[e.key];
  if (!name) return;
  e.preventDefault();
  handleKey(name);
}, true);

/* ── the sidebar (Netflix-style): Home, Assistant, Browser, Screensaver, Settings ─────────────────
   Collapsed it is a column of icons; with focus on it, a panel slides out with the labels. Both are
   transforms and opacity only, over the frozen glass, so opening it costs the GPU nothing to draw. */
// In the computer's order (Home, Browser, Assistant, Files), with the Screensaver as the TV's own; no Devices here.
const RAIL = [
  { id: "home", label: "Home", ic: sym('<path d="M3 11 12 3l9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>') },
  { id: "browser", label: "Browser", ic: sym('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>') },
  { id: "assistant", label: "Assistant", ic: sym('<path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M19 11a7 7 0 0 1-14 0M12 18v3"/>') },
  { id: "files", label: "Files", ic: sym('<path d="M4 7a2 2 0 0 1 2-2h4l2 2.5h6a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/>') },
  { id: "saver", label: "Screensaver", ic: sym('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>') },
  { id: "overlay", label: "Sidebar", ic: Panel.IC.side, foot: true },
  { id: "settings", label: "Settings", ic: SYM.gear, foot: true },
];
S.view = "home";
S.rail = 0;
function renderRail() {
  // Settings sits on its own at the foot of the rail, like Netflix; up and down still walk the whole list.
  const item = (r, i) => `<div class="rail-item" data-r="${i}" data-id="${r.id}"><span class="ic">${r.ic}</span><span class="lb">${esc(r.label)}</span></div>`;
  $("#railItems").innerHTML = RAIL.map((r, i) => (r.foot ? "" : item(r, i))).join("");
  $("#railFoot").innerHTML = RAIL.map((r, i) => (r.foot ? item(r, i) : "")).join("");
  paintRail();
}
function paintRail() {
  // Settings opens over the page it came from, but it's where you are while it's open.
  const here = S.overlay === "settings" ? "settings" : S.view;
  document.querySelectorAll(".rail-item").forEach((n) => {
    n.classList.toggle("sel", S.zone === "rail" && Number(n.dataset.r) === S.rail);
    n.classList.toggle("here", n.dataset.id === here);
  });
}
function railOpen(on) {
  $("#rail").classList.toggle("open", on);
}
function openRail() {
  if (S.overlay && S.overlay !== "settings") return;
  if (S.overlay === "settings") closeSettings();
  S.railFrom = S.zone;
  S.zone = "rail";
  S.rail = Math.max(0, RAIL.findIndex((r) => r.id === S.view));
  railOpen(true);
  // The tile stays lifted behind the sidebar: dropping it and lifting it again on close cost 50-80 ms frames.
  paintRail();
}
function closeRail() {
  if (S.zone !== "rail") return;
  railOpen(false);
  S.zone = S.railFrom === "favs" && hasFavs() && S.view === "home" ? "favs" : "grid";
  paintRail();
  if (S.view === "home") applyFocus();
  else if (S.view === "assistant") Assistant?.focus();
  else if (S.view === "files") Files.focus();
}
function setView(id) {
  const a = id !== "home";
  $("#assistantView").classList.toggle("shown", id === "assistant");
  $("#filesView").classList.toggle("shown", id === "files");
  $("#page").classList.toggle("away", a);
  $(".when").classList.toggle("away", a);
}
function showView(id) {
  if ((id === "files" || id === "assistant") && LOCK.locked(id) && Date.now() - (OPENED[id] || 0) >= lockSpan()) return unlocked(id, id === "files" ? "Files" : "Assistant", () => showView(id));
  // Home is left as it was: the row you were in comes back with it.
  if (S.view === "home" && id !== "home") S.homeZone = S.zone === "rail" ? S.railFrom : S.zone === "player" ? "favs" : S.zone;
  S.view = id;
  setView(id);
  if (id === "assistant") { Assistant ? Assistant.show() : toast("The assistant needs LocalHub on the laptop"); }
  else Assistant?.hide();
  if (id === "files") Files.show(); else Files.hide();
  if (id === "home") { S.zone = S.homeZone === "favs" && hasFavs() ? "favs" : "grid"; applyFocus(); }
  paintRail();
}
function railKey(name) {
  if (name === "up") { S.rail = Math.max(0, S.rail - 1); return paintRail(); }
  if (name === "down") { S.rail = Math.min(RAIL.length - 1, S.rail + 1); return paintRail(); }
  if (name === "right" || name === "back" || name === "menu") return closeRail();
  if (name !== "enter") return;
  const id = RAIL[S.rail].id;
  // Settings and the assistant open first, and the sidebar folds away a moment later under them: doing both in
  // one frame cost a 100+ ms frame on a Fire TV Stick.
  if (id === "settings" || id === "assistant" || id === "files") {
    if (S.view === "home") S.homeZone = S.railFrom;
    S.zone = S.railFrom === "favs" && id === "settings" ? "favs" : "grid";
    if (id === "settings") openSettings(); else showView(id);
    setTimeout(() => { railOpen(false); paintRail(); }, 320);
    return;
  }
  railOpen(false);
  if (S.view === "home") S.homeZone = S.railFrom;
  S.zone = S.railFrom === "favs" && S.view === "home" ? "favs" : "grid";
  if (id === "home") return showView(id);
  paintRail();
  if (S.view === "home") applyFocus();
  if (id === "browser") { const app = APPS.find((a) => a.id === "browser") || Stream.STREAM_APPS.find((a) => a.id === "browser"); return app ? openApp(app) : toast("The browser runs on the laptop: open LocalHub TV from the hub"); }
  if (id === "saver") return startSaver(); if (id === "overlay") return openWidgets();
  if (id === "settings") return openSettings();
}

/* ── frozen glass (after APL Launcher's): the wallpaper blurred once, by shrinking it to 48×27 and back
   up to 480×270, then shown behind each glass surface at the stage position it sits over. Nothing
   filters live, so focus moves and panels slide without the GPU redrawing a blur. */
// Home's cover (the TV app's, while Android brings LocalHub back) shows this wallpaper, fetched once by the TV app.
function sendCover() {
  if (!NATIVE || !IN_HUB) return;
  const m = /url\(["']?([^"')]+)["']?\)/.exec($("#hub-wall").style.backgroundImage || "");
  if (!m || m[1].startsWith("data:")) return;
  try { const u = new URL(m[1], location.href); if (u.origin === location.origin) setTimeout(() => native("setCover", u.pathname), 4000); } catch { /* not a URL */ }
}

async function bakeGlass() {
  const m = /url\(["']?([^"')]+)["']?\)/.exec($("#hub-wall").style.backgroundImage || ""); // set by applyLook; the computed style forced a whole-page style pass
  if (m?.[1] === bakeGlass.url) return;
  bakeGlass.url = m?.[1];
  if (!m) return document.documentElement.style.removeProperty("--frozen");
  // Kept from last time: blurring the 4K photo took the stick ~440 ms of every start.
  const key = "localhub.tv.frozen:" + m[1];
  const kept = (() => { try { return localStorage.getItem(key); } catch { return null; } })();
  if (kept) return document.documentElement.style.setProperty("--frozen", `url(${kept})`);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = m[1];
    await img.decode();
    const tiny = document.createElement("canvas");
    tiny.width = 48; tiny.height = 27;
    tiny.getContext("2d").drawImage(img, 0, 0, 48, 27);
    const big = document.createElement("canvas");
    big.width = 480; big.height = 270;
    const g = big.getContext("2d");
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(tiny, 0, 0, 480, 270);
    const url = big.toDataURL("image/jpeg", 0.85);
    document.documentElement.style.setProperty("--frozen", `url(${url})`);
    try {
      Object.keys(localStorage).filter((k) => k.startsWith("localhub.tv.frozen:")).forEach((k) => localStorage.removeItem(k));
      localStorage.setItem(key, url);
    } catch { /* storage off: baked again next time */ }
  } catch (e) { console.warn("glass", e); }
}

/* ── the entry code (lock.js, kept by the hub): to get in here, or into a place or an app ─────────────── */
const LOCK = createLock({
  host: $("#stage"),
  store: NATIVE && typeof NATIVE.lockData === "function" ? { read: () => native("lockData", null), write: (t) => native("lockData", t) } : { read: () => localStorage.getItem("localhub.lock"), write: (t) => localStorage.setItem("localhub.lock", t) },
  changed: () => { sendKeys(); lockTv(); },
});
const OPENED = {}; // place -> when it was last unlocked or used
let tvOk = false, awayAt = 0, lastKeyAt = Date.now();
const lockSpan = () => Math.max(LOCK.conf().after * 60_000, 4000);
function lockTv() {
  if (PREVIEW || tvOk || !LOCK.locked("tv") || LOCK.isOpen()) return;
  LOCK.ask({ title: HUB.name || "LocalHub", cancel: false, remote: true, place: () => LOCK.locked("tv") }).then((ok) => { if (ok) { tvOk = true; lastKeyAt = Date.now(); } else lockTv(); });
}
function lockAgain(gone) { if (LOCK.locked("tv") && gone >= LOCK.conf().after * 60_000) { tvOk = false; for (const k in OPENED) delete OPENED[k]; lockTv(); } }
document.addEventListener("visibilitychange", () => { if (document.hidden) awayAt = Date.now(); else if (awayAt) lockAgain(Date.now() - awayAt); });
// fn runs once the place is open. Asked again after the time you chose.
function unlocked(place, label, fn) {
  const need = place.startsWith("app:") ? LOCK.lockedApp(place.slice(4)) : LOCK.locked(place);
  if (PREVIEW || !need || Date.now() - (OPENED[place] || 0) < lockSpan()) { if (need) OPENED[place] = Date.now(); return fn(); }
  LOCK.ask({ title: label, remote: true, place: () => (place.startsWith("app:") ? LOCK.lockedApp(place.slice(4)) : LOCK.locked(place)) }).then((ok) => { if (ok) { OPENED[place] = Date.now(); fn(); } });
}
if (!PREVIEW) { lockTv(); if (IN_HUB) { LOCK.load().then(lockTv); setInterval(() => LOCK.load(), 30_000); } }

function runButton(name) {
  if (name === "mic") { micNow(); return true; }
  if (name === "home") { window.haven.home(); return true; }
  if (name === "assistant") { if (S.overlay === "saver") stopSaver(); if (S.overlay === "settings") closeSettings(); closeRail(); showView("assistant"); return true; }
  if (name.startsWith("app:")) { if (S.overlay === "saver") stopSaver(); const app = findApp(name.slice(4)); app ? runIntent({ type: "launch", app }) : toast(`No app called “${name.slice(4)}” here`); return true; }
  if (name === "overlay") { if (S.overlay === "saver") stopSaver(); if (S.overlay === "settings") closeSettings(); if (S.overlay === "wpanel") { closeWidgets(); return true; } if (S.overlay) return true; closeRail(); if (S.view !== "home") showView("home"); openWidgets(); return true; }
  if (name === "files") { if (S.overlay === "saver") stopSaver(); if (S.overlay === "settings") closeSettings(); closeRail(); showView("files"); return true; }
  if (name === "sleep") { sleepNow(); return true; }
  if (name === "volup" || name === "voldown") { volStep(name === "volup" ? 1 : -1); if (S.overlay === "wpanel") paintWpanel(); return true; }
  if (name === "mute") { native("volume", 0); toast("Mute works from the remote itself"); return true; }
  if (name === "browser") { if (S.overlay === "saver") stopSaver(); if (S.overlay === "settings") closeSettings(); closeRail(); const app = APPS.find((a) => a.id === "browser") || Stream.STREAM_APPS.find((a) => a.id === "browser"); app ? openApp(app) : toast("The browser runs on the laptop: open LocalHub there"); return true; }
  if (name === "settings" && S.overlay !== "settings") { if (S.overlay) return false; closeRail(); openSettings(); return true; }
  if (name === "saver" && !S.overlay) { startSaver(); return true; }
  return false;
}
function handleKey(raw) {
  S.touched = true;
  if (LOCK.isOpen()) { if (S.overlay === "saver") stopSaver(); lastKeyAt = Date.now(); return LOCK.key(raw); }
  if (LOCK.conf().after && Date.now() - lastKeyAt > LOCK.conf().after * 60_000) { const gone = Date.now() - lastKeyAt; lastKeyAt = Date.now(); if (LOCK.locked("tv")) { if (S.overlay === "saver") stopSaver(); return lockAgain(gone); } }
  lastKeyAt = Date.now();
  if (S.overlay === "remote") return remoteKey(raw);
  const name = buttonAction(raw);
  if (name === "none") return;
  if (Hey.key(name)) return;
  if (runButton(name)) return;
  // Typing in the search bar: Back closes it (keeping what's typed) and stays on it.
  const sb = document.activeElement?.classList?.contains("sb") ? document.activeElement : null;
  if (sb && name === "back") return endSearch(sb, true);
  armSaver();
  if (S.overlay === "saver") return stopSaver();
  // Opening an app: Back always comes home, even if the app never came up.
  if (S.overlay === "launch") { if (name === "back") endLaunch(); return; }
  if (S.overlay === "stream") return void Stream.key(name);
  if (S.overlay === "hub") { if (name === "back") closeHub(); return; }
  if (name === "help") { prefs.help = !prefs.help; savePrefs(); return showKeys(prefs.help); }
  if (S.overlay === "modal") { if (name === "back") closeModal(false); return; }
  if (S.overlay === "tilemenu") return tileMenuKey(name);
  if (S.overlay === "wallpick") return wallKey(name);
  if (S.overlay === "wpanel") return wpKey(name);
  if (S.moving) return moveKey(name);
  if (S.pendingOpen && name === "enter") { const app = S.pendingOpen; S.pendingOpen = null; return launch(app, () => openApp(app)); }
  S.pendingOpen = null;
  if (name === "ai") { if (S.overlay === "settings") closeSettings(); closeRail(); showView("assistant"); return Assistant?.voice(); }
  if (name === "settings") { if (S.overlay === "settings") return closeSettings(); closeRail(); if (S.view !== "home") showView("home"); return openSettings(); }
  if (S.zone === "rail") return railKey(name);
  if (S.view === "files" && !S.overlay && S.zone !== "rail") {
    if (Files.key(name)) return;
    if (name === "left" || name === "menu") return openRail();
    if (name === "back") return showView("home");
    return;
  }
  if (S.view === "assistant" && !S.overlay) {
    if (Assistant?.key(name)) return;
    if (name === "left" || name === "menu") return openRail();
    if (name === "back") return showView("home");
    return;
  }
  if (window.HubChat?.listening?.() && name === "back") { if (window.HubChat.cancelVoice) window.HubChat.cancelVoice(); else window.HubVoice?.cancel?.(); return; }
  if (S.zone === "bar" && document.activeElement === chatHost()) {
    if (name === "back") {
      const root = chatHost().shadowRoot;
      if (root.querySelector(".full.on, .card.on")) { (root.activeElement || chatInput())?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true })); return; }
      leaveBar(); S.zone = "grid"; return applyFocus();
    }
    if (name === "menu") { leaveBar(); return openCC(); }
    return;
  }
  if (S.overlay === "wdetail" && WD.music) return fullKey(name);
  if (S.overlay === "wdetail") return widgetKey(name);
  if (S.overlay === "cc") {
    if (name === "back" || name === "menu") return closeCC();
    if (name === "enter") return ccActivate();
    if (name === "left") return ccMove(-1, 0);
    if (name === "right") return ccMove(1, 0);
    if (name === "up") return ccMove(0, -1);
    if (name === "down") return ccMove(0, 1);
    return;
  }
  if (S.overlay === "settings") {
    if (name === "back" || name === "menu") return closeSettings();
    if (name === "up") return settingsMove(-1);
    if (name === "down") return settingsMove(1);
    if (name === "rew" || name === "ff") { for (let i = 0; i < 5; i++) settingsMove(name === "ff" ? 1 : -1); return; }
    if (name === "enter") return settingsActivate();
    return;
  }
  switch (name) {
    case "left": return move(-1, 0);
    case "right": return move(1, 0);
    case "up": return move(0, -1);
    case "down": return move(0, 1);
    case "enter": if (S.zone === "player") return wgEnter(); return press(activate);
    case "hold": return S.zone === "player" ? widgetMenu(String(S.mp).split("|")[0]) : openTileMenu();
    case "menu": {
      // On one of your websites, ☰ twice removes it (from the hub, so everywhere); anywhere else ☰ opens the sidebar.
      const it = ITEMS[S.i];
      if (S.zone === "grid" && it?.kind === "site") return removeSitePress(it);
      return openRail();
    }
    case "saver": return startSaver();
    case "rew":
    case "ff": {
      // A page at a time: three rows, landing in the same column.
      if (S.zone !== "grid") { S.zone = "grid"; return applyFocus(); }
      const n = ITEMS.length, col = S.i % COLS, lastRow = Math.floor((n - 1) / COLS);
      const row = Math.max(0, Math.min(lastRow, Math.floor(S.i / COLS) + (name === "ff" ? 3 : -3)));
      S.i = Math.min(row * COLS + col, n - 1);
      return applyFocus();
    }
    case "back":
      if (S.zone === "player") return move(0, 1);
      if (S.favSelect) { stopFavSelect(); return toast("Stopped picking a favorite"); }
      if (S.search && S.zone === "grid") { S.search = ""; const sb = $("#favTrack .sb"); if (sb) sb.value = ""; loadItems(); S.i = 0; renderGrid(); return toast("Showing every app"); }
      if (S.zone === "favs") { if (S.f !== favStart()) { S.f = favStart(); return applyFocus(); } return openRail(); }
      if (S.zone !== "grid") { S.zone = "grid"; return applyFocus(); }
      if (hasFavs() && S.i < COLS) { S.zone = "favs"; S.f = favStart(); return applyFocus(); }
      if (S.i === 0) return openRail();
      if (S.i >= COLS) { S.i = S.i % COLS; return applyFocus(); }
      if (S.i !== 0) { S.i = 0; return applyFocus(); }
      return;
    default:
  }
}
function press(fn) {
  const node = $(".app.is-focused");
  if (!node) return fn();
  node.classList.add("pressed");
  setTimeout(() => { node.classList.remove("pressed"); fn(); }, 80); // OK already waits for the key to come up
}

/* ── Remote buttons: what each button does, on any remote or controller ─────
   Arrows, OK and Back always do what they do, so nobody can lock themselves out. Every other button (a Fire TV
   remote's ☰ ⏯ ⏪ ⏩, a game controller's X Y L R Start, a TV remote's colour and number keys, which the TV app
   passes on as "key:<code>") does what Settings › Remote buttons says. ☰ is the microphone unless changed. */
// Chosen on the TV here or on the computer (Settings › Fire TV remote): kept in the hub (tv.buttons), so both agree.
const buttonsNow = () => (IN_HUB && SETTINGS?.tv?.buttons ? { ...(prefs.buttons || {}), ...SETTINGS.tv.buttons } : prefs.buttons || {});
const buttonAction = (name) => Remote.actionOf(name, buttonsNow());
const ANDROID_KEYS = { 96: "A", 97: "B", 98: "C", 99: "X", 100: "Y", 101: "Z", 102: "L1", 103: "R1", 104: "L2", 105: "R2", 106: "Left stick", 107: "Right stick", 108: "Start", 109: "Select", 110: "Guide", 172: "Guide", 183: "Red", 184: "Green", 185: "Yellow", 186: "Blue", 166: "Channel up", 167: "Channel down" };
function buttonLabel(name) {
  if (Remote.BUTTONS.some((b) => b.id === name)) return Remote.labelOf(name);
  if (name === "settings") return "Settings button";
  const code = Number(String(name).replace(/^key:/, ""));
  if (ANDROID_KEYS[code]) return `${ANDROID_KEYS[code]} button`;
  if (code >= 7 && code <= 16) return `${code - 7} key`;
  if (code >= 29 && code <= 54) return `${String.fromCharCode(36 + code)} key`;
  if (code >= 131 && code <= 142) return `F${code - 130} key`;
  return `Button ${code || name}`;
}
function buttonSummary() {
  const set = Object.entries(Remote.merged(buttonsNow())).filter(([k, v]) => v !== k).map(([k, v]) => `${buttonLabel(k)}: ${Remote.actionName(v)}`);
  return set.slice(0, 3).join(" · ") + (set.length > 3 ? " …" : "");
}
// The same buttons while another app is open (tv-keys.mjs on the hub starts it on the TV): the hub is told what each does.
let keysSent = "", KEYS = { state: "none" };
async function keysPost(body) {
  if (!IN_HUB) return;
  try { const r = await fetch("/api/tv/keys", body ? { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify(body) } : { cache: "no-store" }); if (r.ok) KEYS = await r.json(); } catch { /* the hub is away */ }
  paintRemote();
}
function sendKeys() {
  if (!NATIVE || !IN_HUB) return;
  const map = Remote.nativeMap(buttonsNow(), (n) => (LOCK.lockedApp(n) ? "" : (APPS.find((a) => a.pkg && a.name === n) || {}).pkg || ""));
  const json = JSON.stringify(map);
  if (json !== keysSent) { keysSent = json; keysPost({ map }); }
}
const KEYS_SAY = { off: "Off", starting: "Starting…", on: "On", error: "Couldn’t start", none: "Needs LocalHub" };
function toggleKeys() {
  if (!NATIVE) return toast("Turn this on at the TV");
  const on = !KEYS.on;
  keysPost({ on });
  let n = 10;
  const look = () => { keysPost(); if (S.overlay === "remote" && (n-- > 0 || KEYS.state === "starting") && n > -20) setTimeout(look, 1500); };
  setTimeout(look, 1500);
}
async function saveButtons(map, say) {
  prefs.buttons = map;
  savePrefs();
  if (IN_HUB) {
    if (SETTINGS) SETTINGS.tv = { ...(SETTINGS.tv || {}), buttons: map };
    try {
      const r = await fetch("/api/hub/settings", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ tv: { buttons: map } }) });
      if (!r.ok) return toast("LocalHub couldn't save that");
    } catch { return toast("LocalHub didn't answer"); }
  }
  toast(say);
  sendKeys();
  paintRemote();
}
// Settings › Fire TV remote: the remote itself. Up and Down go through its buttons, and pressing one on the real
// remote goes straight to it; OK picks what it does.
function openButtons() {
  S.rmAt = S.rmAt || "menu";
  S.rmFrom = S.overlay;
  keysPost();
  paintRemote();
  $("#remote").classList.add("on");
  setOverlay("remote");
}
function paintRemote() {
  const box = $("#remote .rm-card");
  if (!box) return;
  const b = buttonsNow(), kind = S.rmKind || "remote";
  const cons = NATIVE && typeof NATIVE.controllers === "function" ? safeJson(native("controllers"), []) || [] : [];
  const html = `<div class="rm-left">${Remote.pictureHTML(kind, S.rmAt, b)}</div><div class="rm-right"><div class="rm-kinds">${Remote.KINDS.map(([k, t]) => `<span class="${k === kind ? "on" : ""}">${t}</span>`).join("")}</div><p>${kind === "other" ? "Press any button on it and it appears here." : "Press a button, or choose one here. OK changes what it does. Left and right change controller."}${cons.length ? ` Connected: ${esc(cons.map((c) => c.name).join(", "))}.` : ""}</p><div class="rm-rows"><button type="button" class="rm-row${S.rmAt === "everywhere" ? " sel" : ""}" data-rm="everywhere" tabindex="-1"><span>In every app</span><em>${KEYS_SAY[KEYS.state] || "Off"}</em></button><button type="button" class="rm-row${S.rmAt === "pair" ? " sel" : ""}" data-rm="pair" tabindex="-1"><span>Connect a remote or controller</span><em>Fire TV settings</em></button>${Remote.rowsHTML(S.rmAt, b, kind)}</div><p class="rm-why">${esc(KEYS.state === "error" && KEYS.why ? KEYS.why : "Buttons marked Fire TV need “In every app”. Arrows, OK and Back never change. Hold Back ten seconds to let go of the remote.")}</p></div>`;
  if (box._html !== html) { box.innerHTML = html; box._html = html; }
  box.querySelector(".rm-row.sel")?.scrollIntoView({ block: "nearest" });
}
function remoteKey(raw) {
  const ids = ["everywhere", "pair", ...Remote.rowIds(buttonsNow(), S.rmKind || "remote")], at = ids.indexOf(S.rmAt);
  if (raw === "back") { $("#remote").classList.remove("on"); setOverlay(S.rmFrom === "settings" ? "settings" : null); if (S.overlay === "settings") renderSettings(); return; }
  if (raw === "up" || raw === "down") { S.rmAt = ids[clamp(at + (raw === "down" ? 1 : -1), 0, ids.length - 1)]; return paintRemote(); }
  if (raw === "enter" || raw === "hold") {
    if (S.rmAt === "reset") return saveButtons({}, "Every button is back to standard: Menu is the microphone");
    return S.rmAt === "everywhere" ? toggleKeys() : S.rmAt === "pair" ? (NATIVE && typeof NATIVE.openControllers === "function" ? native("openControllers") : toast("Connect it in the TV's own settings")) : openButtonMenu(S.rmAt);
  }
  if (raw === "help") return;
  if (raw === "left" || raw === "right") {
    const ks = Remote.KINDS.map(([k]) => k), i = clamp(ks.indexOf(S.rmKind || "remote") + (raw === "right" ? 1 : -1), 0, ks.length - 1);
    if (ks[i] !== (S.rmKind || "remote")) { S.rmKind = ks[i]; S.rmAt = Remote.rowIds(buttonsNow(), S.rmKind)[0]; paintRemote(); }
    return;
  }
  S.rmKind = Remote.kindOf(raw);
  S.rmAt = raw;
  paintRemote();
}
function openButtonMenu(id) {
  S.buttonFor = id;
  const now = buttonAction(id);
  const apps = [...new Set([...FAVS.filter(isPicked), ...APPS.filter((a) => a.recentAt).sort((a, b) => b.recentAt - a.recentAt)].map((a) => a.name))].slice(0, 8);
  S.menu = [...Remote.ACTIONS, ...apps.map((n) => [`app:${n}`, `Open ${n}`])].map(([a, label]) => ({ id: `btn:set:${a}`, label: a === now ? `${label} ✓` : label, ic: "" }));
  S.menuAt = Math.max(0, S.menu.findIndex((m) => m.id === `btn:set:${now}`));
  S.menuFor = null;
  S.menuFrom = "remote";
  $("#tileMenuName").textContent = buttonLabel(id);
  $("#tileMenuList").innerHTML = S.menu.map((m, i) => `<div class="tilemenu-item" data-m="${i}"><span>${esc(m.label)}</span></div>`).join("");
  paintTileMenu();
  $("#tileMenuList").querySelector(".sel")?.scrollIntoView({ block: "center" });
  $("#tileMenu").classList.add("on");
  setOverlay("tilemenu");
}
function buttonPick(act) {
  if (!act.startsWith("set:") || !S.buttonFor) return;
  const name = S.buttonFor, to = act.slice(4);
  S.buttonFor = null;
  saveButtons({ ...buttonsNow(), [name]: to }, `${buttonLabel(name)}: ${Remote.actionName(to)}`);
}

// The microphone button: the laptop listens for a request now (no "Hey LocalHub" needed). With the laptop not
// listening, the Assistant's own Talk: the remote's dictation on a Fire TV.
async function micNow() {
  if (S.overlay === "saver") stopSaver();
  if (IN_HUB) {
    const r = await fetch("/api/tv/listen/now", { method: "POST", headers: { "x-hub": "1" } }).then((x) => x.json()).catch(() => null);
    if (r?.ok) return;
    // The microphone isn't listening yet: started, and asked again when it is.
    toast("Starting the microphone…");
    if (!r?.on) await fetch("/api/tv/listen", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ on: true }) }).catch(() => null);
    for (let i = 0; i < 12; i++) {
      await wait(1000);
      const again = await fetch("/api/tv/listen/now", { method: "POST", headers: { "x-hub": "1" } }).then((x) => x.json()).catch(() => null);
      if (again?.ok) return;
      if (again?.error) return toast(again.error);
    }
    return toast("The computer’s microphone isn’t answering");
  }
  toast("Connect to LocalHub on your computer to talk to it");
}

/* ── Settings › LocalHub: search again, the address, pairing, forgetting ── */
function openConnMenu() {
  S.menu = [
    { id: "conn:find", label: "Search the network again", ic: SYM.search },
    { id: "conn:address", label: "Type its address", ic: SYM.input },
    ...(!HUB.paired ? [{ id: "conn:pair", label: "Pair this TV", ic: SYM.plus }] : []),
    { id: "conn:forget", label: "Forget LocalHub", ic: SYM.trash },
  ];
  S.menuAt = 0;
  S.menuFor = null;
  S.menuFrom = S.overlay;
  $("#tileMenuName").textContent = "LocalHub";
  $("#tileMenuList").innerHTML = S.menu.map((m, i) => `<div class="tilemenu-item" data-m="${i}">${m.ic}<span>${esc(m.label)}</span></div>`).join("");
  paintTileMenu();
  $("#tileMenu").classList.add("on");
  setOverlay("tilemenu");
}
function connAction(id) {
  if (id === "find") { HUB.searching = true; native("findHub"); toast("Looking for LocalHub…"); }
  else if (id === "address") return openModal("LocalHub address", "The laptop's address on your network, and the hub's port.", HUB.url.replace(/^https?:\/\//, ""), (v) => { native("setHub", v.trim()); HUB.paired = false; probeNative(); });
  else if (id === "pair") return openPairing();
  else if (id === "forget") { native("forgetHub"); HUB.paired = false; toast("This TV forgot LocalHub"); }
  renderSettings();
}

/* ── Settings › Wallpaper: pick one on the TV ──────────────────────────── */
const WALL_NAMES = { aurora: "Aurora", dusk: "Dusk", graphite: "Graphite", ocean: "Ocean", sand: "Sand", "mono-light": "Light", "mono-dark": "Dark", noise: "Grain", none: "None" };
function wallName(id) {
  if (WALL_NAMES[id]) return WALL_NAMES[id];
  const g = (SETTINGS?.wallpaper?.custom || []).find((w) => w.id === id) || (SETTINGS?.wallpaper?.uploads || []).find((w) => w.id === id);
  return g?.name || cap(String(id || "").replace(/^custom-/, "")) || "Custom";
}
// Every wallpaper: the built-in ones (their small pictures, not the 4K photos), your gradients and your uploads.
function wallChoices() {
  const w = SETTINGS?.wallpaper || {};
  return [
    ...Object.keys(BUILTIN_WALLS).map((id) => ({ id, name: wallName(id), pic: TV_PHOTOS[id] ? `./photos/thumbs/${id}.jpg` : `./wallpapers/${id}.svg` })),
    ...(w.custom || []).map((g) => ({ id: g.id, name: wallName(g.id), css: gradCss(g) })),
    ...(w.uploads || []).map((u) => ({ id: u.id, name: wallName(u.id), pic: `/api/hub/wallpapers/${u.file}` })),
  ];
}
function openWallPicker() {
  S.walls = wallChoices();
  const cur = SETTINGS?.wallpaper?.current ?? "aurora";
  S.wallAt = Math.max(0, S.walls.findIndex((x) => x.id === cur));
  paintWallGrid();
  $("#wallPick").classList.add("on");
  S.wallFrom = S.overlay;
  S.overlay = "wallpick";
}
function paintWallGrid() {
  const cur = SETTINGS?.wallpaper?.current ?? "aurora";
  $("#wallGrid").innerHTML = S.walls.map((x, i) => `<div class="wp${i === S.wallAt ? " sel" : ""}" data-w="${i}"><div class="wp-pic"${x.css ? ` style="background:${esc(x.css)}"` : ""}>${x.pic ? `<img src="${esc(x.pic)}" alt="" decoding="async">` : ""}${x.id === cur ? `<span class="wp-check">${sym('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 3)}</span>` : ""}</div><div class="wp-name">${esc(x.name)}</div></div>`).join("");
  // More than two rows: the grid slides so the chosen row stays in view.
  const row = Math.floor(S.wallAt / 4);
  $("#wallGrid").style.transform = row > 1 ? `translateY(${-(row - 1) * 260}px)` : "";
}
function closeWallPicker() {
  $("#wallPick").classList.remove("on");
  S.overlay = S.wallFrom || null;
  if (S.overlay === "settings") renderSettings();
}
async function wallKey(name) {
  const n = S.walls.length;
  const d = { left: -1, right: 1, up: -4, down: 4 }[name];
  if (d) { const to = S.wallAt + d; if (to >= 0 && to < n) { S.wallAt = to; paintWallGrid(); } return; }
  if (name === "back" || name === "menu") return closeWallPicker();
  if (name !== "enter") return;
  const pick = S.walls[S.wallAt];
  if (!pick || pick.id === (SETTINGS?.wallpaper?.current ?? "aurora")) return closeWallPicker();
  try {
    const r = await fetch("/api/hub/settings", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ wallpaper: { current: pick.id } }) });
    if (!r.ok) return toast("LocalHub couldn't save that");
    await syncHub();
    paintWallGrid();
    toast(`Wallpaper: ${pick.name}`);
  } catch { toast("LocalHub didn't answer"); }
}

/* ── the Favorites row's buttons: + (pick a favorite), sort, search ─────── */
function startFavSelect() {
  if (!IN_HUB) return toast("Pair this TV with LocalHub to keep favorites");
  S.favSelect = true;
  $("#grid").classList.add("picking");
  S.zone = "grid";
  S.i = 0;
  applyFocus();
  toast("Pick an app for Favorites: OK adds it. Back to stop");
}
function stopFavSelect() {
  S.favSelect = false;
  $("#grid").classList.remove("picking");
}
async function pickFavorite(it) {
  stopFavSelect();
  if (!movable(it)) return toast("That one can't be a favorite");
  const favs = SETTINGS?.tv?.favorites || [];
  if (favs.includes(it.id)) return toast(`${it.name} is already in Favorites`);
  await saveTv({ favorites: [...favs, it.id] }, `Added ${it.name} to Favorites`);
}
// How the apps are sorted: recent first (tvOS), A to Z, or your own order (Move, on a tile).
const SORTS = { recent: "Recent first", most: "Most opened", fav: "Favorites first", type: "By type", new: "New and updated", az: "A to Z", za: "Z to A", custom: "Your order" };
const sortMode = () => prefs.sort || (Array.isArray(SETTINGS?.tv?.apps) && SETTINGS.tv.apps.length ? "custom" : "recent");
function openSortMenu() {
  S.menu = Object.entries(SORTS).map(([id, label]) => ({ id: `sort:${id}`, label: label + (sortMode() === id ? "  ✓" : ""), ic: SYM.sort }));
  S.menuAt = Math.max(0, Object.keys(SORTS).indexOf(sortMode()));
  S.menuFor = null;
  $("#tileMenuName").textContent = "";
  $("#tileMenuList").innerHTML = S.menu.map((m, i) => `<div class="tilemenu-item" data-m="${i}">${m.ic}<span>${esc(m.label)}</span></div>`).join("");
  paintTileMenu();
  $("#tileMenu").classList.add("on");
  setOverlay("tilemenu");
}
function setSort(id) {
  prefs.sort = id;
  savePrefs();
  const keep = ITEMS[S.i]?.id;
  loadItems();
  S.i = Math.max(0, ITEMS.findIndex((x) => x.id === keep));
  renderGrid();
  toast(`Apps: ${SORTS[id]}`);
}
// Search: OK on the search bar opens the keyboard; the apps narrow as you type; OK (Enter) goes to the results.
function openSearch() {
  const sb = $("#favTrack .sb");
  if (!sb) return;
  sb.focus();
  try { sb.setSelectionRange(sb.value.length, sb.value.length); } catch { /* fine */ }
  native("setTyping", true);
  native("keyboard", true); // the TV's keyboard opens with the same OK
}
function applySearch(v) {
  const q = String(v || "").trim();
  if (q === (S.search || "")) return;
  S.search = q;
  loadItems();
  S.i = 0;
  renderGrid();
}
document.addEventListener("input", (e) => {
  if (!e.target.classList?.contains("sb")) return;
  clearTimeout(applySearch.t);
  applySearch.t = setTimeout(() => applySearch(e.target.value), 220);
});
// Done typing (Enter, or the keyboard closed): the search is applied and focus goes to the results.
function endSearch(sb, stay) {
  if (endSearch.busy) return;
  endSearch.busy = true;
  native("setTyping", false);
  native("keyboard", false);
  clearTimeout(applySearch.t);
  applySearch(sb.value);
  if (document.activeElement === sb) sb.blur();
  endSearch.busy = false;
  if (stay) return; // left with the arrows: focus moves on from the search bar like any button
  const n = ITEMS.filter(movable).length;
  if (S.search) { S.zone = "grid"; S.i = 0; applyFocus(); toast(n ? `${n} app${n === 1 ? "" : "s"} match “${S.search}”` : `Nothing matches “${S.search}”`); }
}
// The arrows (with the keyboard closed) leave the search bar like any other button in the row.
const SB_ARROWS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
document.addEventListener("keydown", (e) => {
  if (!e.target.classList?.contains("sb") || !SB_ARROWS[e.key]) return;
  e.preventDefault();
  e.stopPropagation();
  endSearch(e.target, true);
  handleKey(SB_ARROWS[e.key]);
}, true);
document.addEventListener("keydown", (e) => {
  if (!e.target.classList?.contains("sb") || (e.key !== "Enter" && e.key !== "Escape")) return;
  e.preventDefault();
  if (e.key === "Escape") e.target.value = S.search || "";
  endSearch(e.target);
}, true);
document.addEventListener("focusout", (e) => { if (e.target.classList?.contains("sb")) endSearch(e.target); });

/* ── hold OK on a tile: Open, Move, Hide ───────────────────────────────── */
const movable = (it) => it && APPS.includes(it);
async function saveTv(patch, done) {
  try {
    const r = await fetch("/api/hub/settings", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ tv: patch }) });
    if (!r.ok) return toast("LocalHub couldn't save that");
    await syncHub();
    if (done) toast(done);
  } catch { toast("LocalHub didn't answer"); }
}
function openTileMenu() {
  const it = focused();
  if ((S.zone !== "grid" && S.zone !== "favs") || !movable(it)) return activate();
  if (!IN_HUB) return toast("Pair this TV with LocalHub to arrange apps");
  S.menu = S.zone === "favs"
    ? [
      { id: "open", label: "Open", ic: SYM.open },
      ...(FAVS.filter(isPicked).length > 1 ? [{ id: "move", label: "Move", ic: SYM.move }] : []),
      { id: "unfav", label: "Remove from Favorites", ic: SYM.unstar },
    ]
    : [
      { id: "open", label: "Open", ic: SYM.open },
      isFav(it) ? { id: "unfav", label: "Remove from Favorites", ic: SYM.unstar } : { id: "fav", label: "Add to Favorites", ic: SYM.star },
      { id: "move", label: "Move", ic: SYM.move },
      { id: "hide", label: "Hide", ic: SYM.hide },
      ...(it.kind === "site" ? [{ id: "remove", label: "Remove website", ic: SYM.trash }] : []),
    ];
  S.menuAt = 0;
  S.menuFor = it;
  $("#tileMenuName").textContent = it.name;
  $("#tileMenuList").innerHTML = S.menu.map((m, i) => `<div class="tilemenu-item" data-m="${i}">${m.ic}<span>${esc(m.label)}</span></div>`).join("");
  paintTileMenu();
  $("#tileMenu").classList.add("on");
  setOverlay("tilemenu");
}
function paintTileMenu() {
  document.querySelectorAll(".tilemenu-item").forEach((n) => n.classList.toggle("sel", Number(n.dataset.m) === S.menuAt));
  document.querySelector(".tilemenu-item.sel")?.scrollIntoView({ block: "nearest" });
}
function closeTileMenu() {
  S.capture = false;
  $("#tileMenu").classList.remove("on");
  setOverlay(S.menuFrom || null); // back to Settings when it was opened from there
  S.menuFrom = null;
}
function tileMenuKey(name) {
  if (name === "up") { S.menuAt = Math.max(0, S.menuAt - 1); return paintTileMenu(); }
  if (name === "down") { S.menuAt = Math.min(S.menu.length - 1, S.menuAt + 1); return paintTileMenu(); }
  if (name === "back" || name === "menu" || name === "hold") return closeTileMenu();
  if (name !== "enter") return;
  const it = S.menuFor, act = S.menu[S.menuAt].id;
  closeTileMenu();
  if (act.startsWith("wd:")) return widgetPick(act.slice(3));
  if (act.startsWith("sort:")) return setSort(act.slice(5));
  if (act.startsWith("conn:")) return connAction(act.slice(5));
  if (act.startsWith("btn:")) return buttonPick(act.slice(4));
  if (act === "open") return press(activate);
  const favs = SETTINGS?.tv?.favorites || [];
  if (act === "fav") return saveTv({ favorites: [...favs.filter((x) => x !== it.id), it.id] }, `Added ${it.name} to Favorites`);
  if (act === "unfav") {
    if (S.zone === "favs" && S.f >= FAVS.length - 2) S.f = Math.max(0, S.f - 1);
    // One of the computer's favorites comes off there too: it's the same row.
    const dk = DESK_OF.get(it.id);
    const off = dk && SETTINGS?.__desk
      ? fetch("/api/desk", { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify({ favorites: SETTINGS.__desk.favorites.filter((x) => x !== dk) }) }).catch(() => {})
      : Promise.resolve();
    return off.then(() => saveTv({ favorites: favs.filter((x) => x !== it.id) }, `Removed ${it.name} from Favorites`));
  }
  const howToMove = S.touch ? "Tap where it should go" : "Move it with the arrows, then press OK";
  if (act === "move") { S.moving = it.id; paintMoving(); return toast(howToMove); }
  if (act === "hide") {
    const hidden = [...new Set([...(SETTINGS?.tv?.hidden || []), it.id])];
    return saveTv({ hidden }, `Hid ${it.name}. Settings, Hidden apps brings it back`);
  }
  if (act === "remove") { S.removeAsk = { id: it.id, at: Date.now() }; return removeSitePress(it); }
}
function paintMoving() {
  document.querySelectorAll(".app.moving").forEach((n) => n.classList.remove("moving"));
  if (S.moving) $(S.zone === "favs" ? `.fav[data-f="${S.f}"]` : `.app[data-i="${S.i}"]`)?.classList.add("moving");
}
// Moving: the arrows swap the tile with its neighbour among the apps; OK or Back keeps the new order.
function moveKey(name) {
  // Within Favorites: left and right only, saved as tv.favorites.
  if (S.zone === "favs") {
    const from = FAVS.findIndex((a) => a.id === S.moving);
    if (name === "enter" || name === "back" || name === "hold") {
      S.moving = null;
      paintMoving();
      return saveTv({ favorites: FAVS.filter(isPicked).map((a) => a.id) }, "Saved your Favorites");
    }
    const d = { left: -1, right: 1 }[name];
    const to = from + (d || 0);
    if (!d || from < 0 || !isPicked(FAVS[to])) return; // only among your favorites, not past the buttons or the +
    const [moved] = FAVS.splice(from, 1);
    FAVS.splice(to, 0, moved);
    S.f = to;
    renderFavs();
    applyFocus();
    return paintMoving();
  }
  const apps = ITEMS.filter(movable);
  const from = apps.findIndex((a) => a.id === S.moving);
  if (name === "enter" || name === "back" || name === "hold") {
    S.moving = null;
    paintMoving();
    return saveTv({ apps: apps.map((a) => a.id) }, "Saved the new order");
  }
  const d = { left: -1, right: 1, up: -COLS, down: COLS }[name];
  if (!d || from < 0) return;
  const to = Math.max(0, Math.min(apps.length - 1, from + d));
  if (to === from) return;
  const [moved] = apps.splice(from, 1);
  apps.splice(to, 0, moved);
  ITEMS = [...apps, ...ITEMS.filter((x) => !movable(x))];
  S.i = to;
  renderGrid();
  paintMoving();
}

/* ── the mouse, on a laptop: hover focuses, click opens, the icon follows ─ */
let pointerTimer = 0;
function hidePointer() { document.body.classList.add("pointer-hidden"); }
// A Fire TV has no pointer: hide it from the start, so the first key press doesn't restyle the whole page
// (body.pointer-hidden * is a rule on every element: 80 ms on a Fire TV Stick, measured).
if (NATIVE) hidePointer();
document.addEventListener("mousemove", (e) => {
  document.body.classList.remove("pointer-hidden");
  clearTimeout(pointerTimer);
  pointerTimer = setTimeout(hidePointer, 3000);
  if (S.overlay) return;
  const app = e.target.closest?.(".app");
  if (!app) return;
  const fav = app.dataset.f !== undefined, i = Number(fav ? app.dataset.f : app.dataset.i);
  if (S.zone !== (fav ? "favs" : "grid") || (fav ? S.f : S.i) !== i) {
    if (S.zone === "bar") leaveBar();
    S.zone = fav ? "favs" : "grid";
    if (fav) S.f = i; else S.i = i;
    applyFocus();
  }
  const r = app.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width - 0.5) * 2;
  const y = ((e.clientY - r.top) / r.height - 0.5) * 2;
  const icon = app.querySelector(".icon");
  clearTimeout(tilt.t);
  icon.style.setProperty("--ry", `${x * 8}deg`);
  icon.style.setProperty("--rx", `${-y * 8}deg`);
  icon.style.setProperty("--gx", `${x * 30}%`);
  icon.style.setProperty("--gy", `${-30 + y * 30}%`);
}, { passive: true });
document.addEventListener("mouseout", (e) => {
  const app = e.target.closest?.(".app");
  if (app && !app.contains(e.relatedTarget)) tilt(0, 0);
});
document.addEventListener("wheel", (e) => {
  if (S.overlay || Math.abs(e.deltaY) < 20 || document.activeElement === chatHost()) return;
  clearTimeout(document.wheelT);
  document.wheelT = setTimeout(() => move(0, Math.sign(e.deltaY)), 30);
}, { passive: true });
function pickTile(a) {
  if (a.dataset.f !== undefined) { S.zone = "favs"; S.f = Number(a.dataset.f); } else { S.zone = "grid"; S.i = Number(a.dataset.i); }
  applyFocus();
}
// Touch (an iPad) and the mouse: holding a tile is the remote's held OK, the tile menu. A right-click too.
const HOLD = { t: null, x: 0, y: 0, fired: false };
document.addEventListener("pointerdown", (e) => {
  S.touch = e.pointerType === "touch";
  HOLD.fired = false;
  clearTimeout(HOLD.t);
  const app = e.target.closest?.(".app");
  if (!app || S.overlay || S.moving || PREVIEW) return;
  HOLD.x = e.clientX; HOLD.y = e.clientY;
  HOLD.t = setTimeout(() => { HOLD.fired = true; pickTile(app); openTileMenu(); }, 550);
}, { passive: true });
document.addEventListener("pointermove", (e) => { if (HOLD.t && Math.hypot(e.clientX - HOLD.x, e.clientY - HOLD.y) > 12) clearTimeout(HOLD.t); }, { passive: true });
document.addEventListener("pointerup", () => clearTimeout(HOLD.t), { passive: true });
document.addEventListener("pointercancel", () => clearTimeout(HOLD.t), { passive: true });
document.addEventListener("contextmenu", (e) => {
  const app = e.target.closest?.(".app");
  if (!app) return;
  e.preventDefault();
  if (S.overlay || S.moving || PREVIEW || HOLD.fired) return;
  pickTile(app);
  openTileMenu();
});
// Moving by touch: tap where the tile should go (in the same row of Favorites, or among the apps).
function moveTo(app) {
  if (S.zone === "favs") {
    if (app.dataset.f === undefined) return toast("Tap a spot in Favorites to put it there");
    const from = FAVS.findIndex((a) => a.id === S.moving), to = Number(app.dataset.f);
    if (from >= 0 && to !== from) { const [m] = FAVS.splice(from, 1); FAVS.splice(to, 0, m); S.f = to; renderFavs(); applyFocus(); }
    return moveKey("enter");
  }
  const target = ITEMS[Number(app.dataset.i)];
  if (app.dataset.f !== undefined || !movable(target)) return toast("Tap another app to put it there");
  const apps = ITEMS.filter(movable);
  const from = apps.findIndex((a) => a.id === S.moving), to = apps.indexOf(target);
  if (from >= 0 && to !== from) { const [m] = apps.splice(from, 1); apps.splice(to, 0, m); ITEMS = [...apps, ...ITEMS.filter((x) => !movable(x))]; S.i = to; renderGrid(); }
  return moveKey("enter");
}

document.addEventListener("click", (e) => {
  if (HOLD.fired) { HOLD.fired = false; return; } // the long press already opened the menu
  if (PREVIEW) { const a = e.target.closest(".app"); if (a) pickTile(a); return; }
  if (S.overlay === "saver") return stopSaver();
  if (S.overlay === "wpanel") {
    const row = e.target.closest("#wpList [data-w]");
    if (row) {
      S.wpAt = row.dataset.w;
      // A tap on a slider sets it where it was tapped.
      if (S.wpAt === "brightness") { const r = row.getBoundingClientRect(); setBrightness(Math.round((1 - (e.clientY - r.top) / r.height) * 10) * 10); return paintWpanel(); }
      paintWpanel();
      return wpKey("enter");
    }
    if (!e.target.closest(".wpanel")) return closeWidgets();
    return;
  }
  if (S.overlay === "wallpick") {
    const wp = e.target.closest(".wp");
    if (wp) { S.wallAt = Number(wp.dataset.w); return wallKey("enter"); }
    if (!e.target.closest(".wallpick-card")) return closeWallPicker();
    return;
  }
  if (S.overlay === "tilemenu") {
    const item = e.target.closest(".tilemenu-item");
    if (item) { S.menuAt = Number(item.dataset.m); paintTileMenu(); return tileMenuKey("enter"); }
    if (!e.target.closest(".tilemenu-card")) return closeTileMenu();
    return;
  }
  const ri = e.target.closest(".rail-item");
  if (ri && !S.overlay) { if (S.zone !== "rail") S.railFrom = S.zone; S.zone = "rail"; S.rail = Number(ri.dataset.r); return railKey("enter"); }
  const hp = e.target.closest("#homeW .mp-b");
  if (hp && !S.overlay) return mediaDo(hp.dataset.w === "play" ? "toggle" : hp.dataset.w);
  const app = e.target.closest(".app");
  if (app && S.moving && !S.overlay) return moveTo(app);
  if (app && !S.overlay) { pickTile(app); return press(activate); }
  const tile = e.target.closest(".cc-tile[data-i]");
  if (tile) { S.cc = Number(tile.dataset.i); paintCC(); return ccActivate(); }
  const row = e.target.closest("#setTrack .row");
  if (row) { S.set = Number(row.dataset.i); paintSettings(); return settingsActivate(); }
  if (e.target.id === "scrim") return closeCC();
  if (e.target.closest("#gearBtn")) return S.overlay === "cc" ? closeCC() : openCC();
  if (S.overlay === "settings" && !e.target.closest(".settings-side")) return closeSettings();
});

function showKeys(on) {
  const k = $("#keys");
  if (NATIVE) { k.hidden = true; return; }
  k.hidden = false;
  k.classList.toggle("gone", !on);
}

/* ── for the hub's Home editor (TV view): what this screen has, and its edits pushed in ── */
window.LocalHubTV = {
  preview: PREVIEW,
  // Every app this screen could show, in the default order.
  apps: () => defaultOrder().map((a) => ({ id: a.id, name: a.name, bg: a.bg, fg: a.fg, icon: a.icon || "", wide: !!a.wide, letter: a.letter || "", img: a.img || a.banner || "" })),
  // The widgets it can draw, for its screensaver (tv.saver.widgets): { id: label }.
  widgets: () => Object.fromEntries(Object.entries(WIDGETS).map(([id, w]) => [id, w.label])),
  apply: (next) => { if (next && typeof next === "object") takeSettings(next); },
  sync: () => syncHub(),
};

/* ── boot ──────────────────────────────────────────────────────────────── */
function showError(err) {
  const box = $("#fatal");
  box.hidden = false;
  box.textContent = "LocalHub TV: " + (err && err.message ? err.message : String(err));
  console.error(err);
}
window.addEventListener("error", (e) => showError(e.error || e.message));
window.addEventListener("unhandledrejection", (e) => showError(e.reason));

function loadScript(src) {
  return new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.head.append(s);
  });
}

const APPS_READY = {}, HUB_READY = {};
let splashReady = null;
async function boot() {
  applyLook();
  loadItems();
  if (hasFavs()) { S.zone = "favs"; S.f = favStart(); } // like Home: the first thing is your Favorites
  renderGrid();
  renderRail();
  Files.init({ el: $("#filesView"), toast, esc, inHub: () => IN_HUB, typing: (on) => native("setTyping", on) });
  Mirror.init({ native, NATIVE, streamOpen: () => S.overlay === "stream" });
  setView("home");
  bakeGlass();
  tick();
  setInterval(tick, 10_000);
  // The opening (splash.js, the same one trylocalhub.com plays) decides when the home screen shows.
  // On a TV the opening also waits (up to 6 s) for the TV's own apps, so the home screen appears whole.
  const appsReady = NATIVE && !APPS.some((a) => a.pkg) ? Promise.race([new Promise((r) => { APPS_READY.resolve = r; }), wait(6000)]) : null;
  (PREVIEW ? Promise.resolve() : Promise.all([window.LocalHubSplash?.done || new Promise((r) => setTimeout(r, 2300)), appsReady])).then(() => { document.body.classList.add("booted"); $("#splash").classList.add("is-gone"); });
  // The opening stays up until the home screen is whole: the settings from the hub and, on a TV, its own apps.
  splashReady = Promise.all([appsReady, IN_HUB ? new Promise((r) => { HUB_READY.resolve = r; setTimeout(r, 4000); }) : null, IN_HUB ? Promise.race([Promise.all([BOARD.warm(), readHubMusic()]), wait(5000)]).catch(() => {}) : null]);
  // Boot timings, for the harness (window.__boot): when the apps, the hub and the home screen were ready.
  window.__boot = { start: Math.round(performance.now()) };
  appsReady?.then(() => { window.__boot.apps = Math.round(performance.now()); });
  // Once the grid is final (the TV's apps and the hub's settings, which add the browser and your websites), every row
  // and Settings are drawn once behind the opening, then it leaves. Walking earlier drew a grid that then changed,
  // and slowed the settings down by competing with them.
  splashReady.then(async () => {
    if (NATIVE && !S.walked && !document.body.classList.contains("booted")) { S.walked = true; window.__boot.walk = Math.round(performance.now()); await walkRows(); }
    window.__boot.home = Math.round(performance.now());
    window.LocalHubSplash?.release?.();
    // Home's cover (the TV app's) waits for this on a page that was still loading.
    window.LocalHubSplash?.done?.then(() => native("drawn"));
    // The voice model wakes up on the laptop a little after start, so the first answer read aloud doesn't wait for it.
    if (IN_HUB && !PREVIEW) setTimeout(() => fetch("/api/tv/voices", { cache: "no-store" }).catch(() => {}), 8000);
  });
  if (PREVIEW) { $("#keys").style.transition = "none"; showKeys(false); }
  else if (!NATIVE) { showKeys(prefs.help); if (prefs.help) setTimeout(() => showKeys(false), 12000); }

  if (IN_HUB) {
    // The hub's own config, browser and assistant: the same agent, tools and conversations.
    await loadScript("/hub-config.js");
    window.__boot.config = Math.round(performance.now());
    HUB.name = window.HUB_CONF?.name || HUB.name;
    HUB.owner = window.HUB_CONF?.owner || "";
    await syncHub();
    window.__boot.hub = Math.round(performance.now());
    HUB_READY.resolve?.();
    Stream.init({ toast, native, NATIVE, setOverlay, closed: () => { S.zone = "grid"; setOverlay(null); window.focus(); if (S.backToSettings) { S.backToSettings = false; openSettings(); } }, changed: () => window.haven.appsChanged() });
    if (!PREVIEW) loadSaverPhotos();
    S.shelfId = null;
    renderGrid();
    if (PREVIEW) { setInterval(syncHub, 30_000); return paintChip(); }
    // The TV is its own light app: the hub's chat.js and browser.js stay on the laptop.
    Assistant = await import("./assistant.js?v=16").catch((e) => { console.warn("assistant", e); return null; });
    Assistant?.init({
      el: $("#assistantView"), toast, native, NATIVE,
      intercept: (t) => window.HubChatHooks?.intercept?.(t) || false,
      listenNow: () => fetch("/api/tv/listen/now", { method: "POST", headers: { "x-hub": "1" } }).then((r) => r.json()).then((r) => !!r.ok).catch(() => false),
      openApp: (id) => { const a = APPS.find((x) => x.id === id); if (a) runIntent({ type: "launch", app: a }); else toast("That app isn't on this TV"); },
      openUrl: (url, name) => { let host = ""; try { host = new URL(url).hostname.replace(/^www\./, ""); } catch { /* not a URL */ } openInStream({ id: `url:${url}`, name: name || host || "Website", url, kind: "site", bg: "#26272d", fg: "#ffffff", letter: (name || host || "W").slice(0, 1).toUpperCase() }); },
      appArt: (id) => { const a = APPS.find((x) => x.id === id); return a ? iconHTML(a) : ""; },
      speechMode: () => speakMode(),
      model: () => (prefs.modelId && (!LIVE.info?.models || LIVE.info.models.some(([id]) => id === prefs.modelId)) ? prefs.modelId : ""),
      voiceMode: () => voicePref() === "Conversation",
      onActivity: (on) => $("#rail").classList.toggle("busy", Boolean(on)),
    });
    setInterval(syncHub, 30_000);
    startCommandLoop();
    reportApps();
    applyBrightness();
    if (NATIVE) { const st = safeJson(native("status"), {}); HUB.paired = Boolean(st.paired); HUB.url = st.hub || ""; }
  } else {
    probeNative();
  }
  paintChip();
  armSaver();
}

boot();
