// The TV's own browser, driven from a computer's Browser tab (tv-web.mjs, BrowserActivity on the TV). The page runs on
// the TV at its full quality; here is a live picture of it, and the mouse, wheel and keyboard drive it.
const post = (p, body) => fetch(p, { method: "POST", headers: { "content-type": "application/json", "x-hub": "1" }, body: JSON.stringify(body) })
  .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { status: r.status }); return j; });
const get = (p) => fetch(p, { headers: { "x-hub": "1" }, cache: "no-store" });

const ICON = {
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  reload: '<svg viewBox="0 0 24 24"><path d="M19 12a7 7 0 1 1-2.1-5M19 4v4h-4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  tv: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 20h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
};

const CSS = `
#tvweb { position: fixed; inset: 0; z-index: 20; display: none; flex-direction: column; background: #0d0e11; color: #fff; font: 500 15px Inter, system-ui, sans-serif; }
#tvweb.on { display: flex; }
#tvweb .tw-bar { display: flex; align-items: center; gap: 6px; padding: 10px 12px; background: #1c1d22; }
#tvweb button { display: grid; place-items: center; width: 40px; height: 40px; border: 0; border-radius: 99px; background: transparent; color: #fff; cursor: pointer; }
#tvweb button:hover:not(:disabled) { background: #2c2d34; } #tvweb button:disabled { opacity: .35; cursor: default; }
#tvweb button svg { width: 22px; height: 22px; }
#tvweb .tw-addr { flex: 1; min-width: 0; height: 40px; padding: 0 18px; border: 0; border-radius: 99px; outline: 0; background: #2a2b31; color: #fff; font: inherit; }
#tvweb .tw-addr:focus { background: #34353d; box-shadow: inset 0 0 0 2px rgba(255,255,255,.35); }
#tvweb .tw-badge { display: flex; align-items: center; gap: 6px; padding: 0 12px; height: 32px; border-radius: 99px; background: #23406f; color: #cfe0ff; font-size: 13px; font-weight: 600; white-space: nowrap; }
#tvweb .tw-badge svg { width: 16px; height: 16px; }
#tvweb .tw-stage { position: relative; flex: 1; min-height: 0; display: grid; place-items: center; overflow: hidden; }
#tvweb .tw-screen { max-width: 100%; max-height: 100%; aspect-ratio: 16 / 9; width: 100%; object-fit: contain; background: #000; cursor: pointer; user-select: none; -webkit-user-drag: none; outline: 0; }
#tvweb .tw-wait { position: absolute; inset: 0; display: grid; place-items: center; color: #9a9ca5; font-size: 16px; text-align: center; padding: 24px; pointer-events: none; }
#tvweb .tw-wait[hidden] { display: none; }
#tvweb img.tw-screen:not([src]) { visibility: hidden; }
#tvweb .tw-screen[hidden] { display: none; }
#tvweb .tw-stage:has(.tw-video:not([hidden])) img.tw-screen { display: none; }
#tvweb .tw-take { padding: 0 16px; width: auto !important; height: 34px !important; background: #2a2b31 !important; font: 600 13px Inter, system-ui, sans-serif; white-space: nowrap; }
.tw-send { position: fixed; right: 18px; top: 18px; z-index: 19; display: flex; align-items: center; gap: 8px; padding: 0 16px 0 12px; height: 40px; border: 0; border-radius: 99px; background: #23406f; color: #e6efff; font: 600 14px Inter, system-ui, sans-serif; cursor: pointer; box-shadow: 0 4px 16px rgba(0,0,0,.35); }
.tw-send:hover { background: #2c4f88; } .tw-send svg { width: 20px; height: 20px; } .tw-send[hidden] { display: none; }
@media (max-width: 700px) { #tvweb .tw-badge span { display: none; } .tw-send { top: auto; bottom: 18px; } }
`;

let el, img, cv, waitMsg, addr, sendBtn, on = false, frameN = 0, framing = false, st = {}, hooks = {};
// Video is showing: the still pictures stop (each one makes the TV draw its whole page again, in software).
let vidOk = false;

export const isOn = () => on;

export function init(h = {}) {
  hooks = h;
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  el = document.createElement("div");
  el.id = "tvweb";
  el.innerHTML = `<div class="tw-bar">
      <button data-a="back" title="Back">${ICON.back}</button><button data-a="forward" title="Forward">${ICON.fwd}</button><button data-a="reload" title="Reload">${ICON.reload}</button>
      <input class="tw-addr" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" placeholder="Search or type an address, on the TV">
      <div class="tw-badge">${ICON.tv}<span>On the TV</span></div>
      <button class="tw-take" data-a="here" title="Back to this computer's browser">This computer</button>
      <button data-a="close" title="Close the browser on the TV">${ICON.close}</button>
    </div>
    <div class="tw-stage"><img class="tw-screen" alt="The TV's browser" tabindex="0"><canvas class="tw-screen tw-video" width="1280" height="720" tabindex="0" hidden></canvas><div class="tw-wait">Opening the browser on the TV…</div></div>`;
  document.body.append(el);
  img = el.querySelector("img.tw-screen");
  cv = el.querySelector("canvas.tw-video");
  waitMsg = el.querySelector(".tw-wait");
  addr = el.querySelector(".tw-addr");
  sendBtn = document.createElement("button");
  sendBtn.className = "tw-send";
  sendBtn.hidden = true;
  sendBtn.innerHTML = `${ICON.tv}<span>Play on the TV</span>`;
  sendBtn.title = "Open this page in the TV's own browser, full quality, and drive it from here";
  document.body.append(sendBtn);
  sendBtn.addEventListener("click", () => sendToTv(hooks.currentUrl?.() || ""));

  el.querySelector(".tw-bar").addEventListener("click", (e) => {
    const a = e.target.closest("button")?.dataset.a;
    if (!a) return;
    if (a === "here") return leave();
    if (a === "close") { cmd({ type: "close" }); return leave(); }
    cmd({ type: a });
  });
  addr.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && addr.value.trim()) { cmd({ type: "go", url: addr.value.trim() }); addr.blur(); img.focus(); }
    if (e.key === "Escape") { addr.value = st.url || ""; addr.blur(); img.focus(); }
  });

  // The mouse: a click is a press on the TV, moving it moves the TV's cursor (a few times a second), the wheel scrolls.
  const at = (e) => {
    const r = e.currentTarget.getBoundingClientRect(), k = Math.min(r.width / 16, r.height / 9), w = 16 * k, h = 9 * k;
    const x = (e.clientX - r.left - (r.width - w) / 2) / w, y = (e.clientY - r.top - (r.height - h) / 2) / h;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
  };
  const both = (type, fn, o) => { img.addEventListener(type, fn, o); cv.addEventListener(type, fn, o); };
  both("click", (e) => { const p = at(e); e.currentTarget.focus(); if (p) { flush(); cmd({ type: "tap", ...p }); } });
  let movedAt = 0;
  both("mousemove", (e) => { const now = performance.now(); if (now - movedAt < 120) return; movedAt = now; const p = at(e); if (p) cmd({ type: "move", ...p }, true); });
  let wheel = { dx: 0, dy: 0, t: 0, p: null };
  both("wheel", (e) => {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    wheel.dx += e.deltaX * k * 1.5; wheel.dy += e.deltaY * k * 1.5; wheel.p = at(e);
    if (wheel.t) return;
    wheel.t = setTimeout(() => { const { dx, dy, p } = wheel; wheel = { dx: 0, dy: 0, t: 0, p: null }; cmd({ type: "scroll", dx: Math.round(dx), dy: Math.round(dy), ...(p || {}) }, true); }, 50);
  }, { passive: false });

  // The keyboard, while the TV's page is in front here: letters as text in small batches, the rest as keys. On the window,
  // capturing, so it comes before the laptop browser's own keyboard handling (stream.js), which may be open underneath.
  window.addEventListener("keydown", (e) => {
    if (!on || e.target === addr) return;
    if ((e.ctrlKey || e.metaKey) && /^[lL]$/.test(e.key)) { e.preventDefault(); addr.focus(); addr.select(); return; }
    if ((e.ctrlKey || e.metaKey) && /^[vV]$/.test(e.key)) { e.preventDefault(); navigator.clipboard?.readText?.().then((t) => t && type(t), () => {}); return; }
    if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); return cmd({ type: "back" }); }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key.length === 1 && e.key !== " ") return type(e.key);
    if (["Enter", "Backspace", "Delete", "Tab", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) { flush(); cmd({ type: "key", key: e.key, shift: e.shiftKey }); }
  }, true);

  poll();
  setInterval(poll, 2500);
}

let typed = "", typedT = 0;
function type(t) { typed += t; clearTimeout(typedT); typedT = setTimeout(flush, 60); }
function flush() { clearTimeout(typedT); if (!typed) return; const text = typed; typed = ""; cmd({ type: "text", text }); }

function cmd(c, quiet) {
  return post("/api/tv/web/cmd", c).catch((e) => { if (!quiet) hooks.toast?.(e.status === 409 ? "The browser isn’t open on the TV" : e.message); });
}

async function poll() {
  try {
    st = await (await get("/api/tv/web/status")).json();
  } catch { return; }
  // The button shows once the TV has its own browser (LocalHub 1.0.20 on the TV).
  sendBtn.hidden = on || !st.native;
  if (!on) return;
  paint();
}

function paint() {
  el.querySelector('[data-a="back"]').disabled = !st.canBack;
  el.querySelector('[data-a="forward"]').disabled = !st.canForward;
  if (document.activeElement !== addr) addr.value = st.url || "";
  if (!st.open) { waitMsg.hidden = false; waitMsg.textContent = frameN ? "The browser on the TV was closed." : "Opening the browser on the TV…"; }
}

export async function sendToTv(url) {
  enter();
  try { await post("/api/tv/web/cmd", { type: "go", url: url || "https://www.google.com/" }); } catch (e) { hooks.toast?.(e.message); }
}

/** Straight to the TV's browser when it's already open there (a computer opening the Browser tab while the TV has it up). */
export async function liveOnTv() {
  try { st = await (await get("/api/tv/web/status")).json(); } catch { return false; }
  if (st.open) enter();
  return !!st.open;
}

function enter() {
  if (on) return;
  on = true;
  el.classList.add("on");
  sendBtn.hidden = true;
  waitMsg.hidden = !!(st.open && frameN);
  img.focus();
  paint();
  // The TV's real screen as video (tv-screen.mjs: H.264 over the TV's debugging connection, decoded here), smooth and
  // full frame rate; still pictures from the TV's browser only where video can't be had.
  video().then((ok) => { if (!ok && on) frames(); });
  hooks.entered?.();
}

function leave() {
  on = false;
  vid?.stop.abort();
  el.classList.remove("on");
  sendBtn.hidden = !st.native;
  hooks.left?.();
}

// Pictures of the TV's screen, each one as soon as it's there, for as long as this is on screen.
async function frames() {
  if (framing) return;
  framing = true;
  let lastUrl = "";
  try {
    let tried = Date.now();
    while (on && !vidOk) {
      // Video every so often while on still pictures (it may not have been ready, or the TV was restarting LocalHub).
      if (!vid && Date.now() - tried > 15000) { tried = Date.now(); video(); }
      let r;
      try { r = await get(`/api/tv/web/frame?after=${frameN}`); } catch { await new Promise((ok) => setTimeout(ok, 1500)); continue; }
      if (r.status !== 200) { if (r.status !== 204) await new Promise((ok) => setTimeout(ok, 1500)); continue; }
      frameN = Number(r.headers.get("x-frame")) || frameN + 1;
      const url = URL.createObjectURL(await r.blob());
      img.src = url;
      if (lastUrl) setTimeout(((u) => () => URL.revokeObjectURL(u))(lastUrl), 1000);
      lastUrl = url;
      waitMsg.hidden = true;
    }
  } finally { framing = false; }
}

// The TV's screen as video: the same stream and decoder as the Devices tab's TV mirror (tabs/tvlook.js).
const bytes = (...l) => { const o = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of l) { o.set(x, i); i += x.length; } return o; };
let vid = null;
async function video() {
  if (!("VideoDecoder" in window) || vid) return !!vid;
  const stop = new AbortController(), g = cv.getContext("2d", { alpha: false, desynchronized: true });
  let dec = null, head = [], conf = null, got = false;
  const reset = (all) => { try { dec?.close(); } catch {} dec = null; if (all) { head = []; conf = null; } };
  const frame = (f) => { try { g.drawImage(f, 0, 0, 1280, 720); } finally { f.close(); } if (!got) { got = true; vidOk = true; cv.hidden = false; waitMsg.hidden = true; } };
  const make = () => { dec = new VideoDecoder({ output: frame, error: () => reset() }); dec.configure(conf); };
  let r;
  try { r = await fetch("/api/tv/screen", { cache: "no-store", signal: stop.signal, headers: { "x-hub": "1" } }); } catch { return false; }
  if (!r.ok || !on) { stop.abort(); return false; }
  const me = vid = { stop };
  const nal = (n) => {
    const type = n[n[2] === 1 ? 3 : 4] & 31, ts = performance.now() * 1000;
    if (type === 7) { reset(true); head = [n]; const o = n[2] === 1 ? 4 : 5; conf = { codec: `avc1.${[n[o], n[o + 1], n[o + 2]].map((v) => v.toString(16).padStart(2, "0")).join("")}`, optimizeForLatency: true }; make(); }
    else if (type === 8) head.push(n);
    else if (type === 5 && conf && dec?.state !== "configured") { make(); dec.decode(new EncodedVideoChunk({ type: "key", timestamp: ts, data: bytes(...head, n) })); dec._key = true; }
    else if (!dec || dec.state !== "configured") return;
    else if (type === 5) { dec.decode(new EncodedVideoChunk({ type: "key", timestamp: ts, data: bytes(...head, n) })); dec._key = true; }
    else if (type === 1 && dec._key) dec.decode(new EncodedVideoChunk({ type: "delta", timestamp: ts, data: n }));
  };
  // No picture in a while: still pictures instead.
  const late = setTimeout(() => { if (!got && vid === me) { stop.abort(); } }, 7000);
  (async () => {
    const rd = r.body.getReader();
    let buf = new Uint8Array(0);
    try {
      for (;;) {
        const { done, value } = await rd.read();
        if (done || !on) break;
        buf = buf.length ? bytes(buf, value) : value;
        let i = 0;
        while (buf.length - i >= 5) {
          const len = new DataView(buf.buffer, buf.byteOffset + i + 1, 4).getUint32(0);
          if (buf.length - i < 5 + len) break;
          const body = buf.slice(i + 5, i + 5 + len), kind = buf[i];
          i += 5 + len;
          if (kind === 1) { try { nal(body); } catch { reset(); } }
        }
        buf = buf.subarray(i);
      }
    } catch {}
    clearTimeout(late);
    reset(true);
    stop.abort();
    if (vid === me) vid = null;
    cv.hidden = true;
    vidOk = false;
    if (!on) return;
    // It dropped (the TV slept, LocalHub on it restarted, the hub restarted) or never started: still pictures meanwhile,
    // and video again in a moment. It used to give up on video for good when a stream ended before its first picture
    // (as one does while the TV restarts LocalHub), and the still pictures went on for as long as the view was open.
    frames();
    setTimeout(() => { if (on) video(); }, got ? 1500 : 5000);
  })();
  return true;
}
