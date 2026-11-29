package local.hub.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.TextUtils;
import android.view.Choreographer;
import android.view.Gravity;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The TV's own browser: the page runs here, on the TV, drawn by the TV at its full resolution and frame rate (Jake,
 * 11-27-2026: "the browser should be running on the TV, high quality high fps"). The remote drives a free cursor like a
 * joystick: hold an arrow and it glides, faster the longer it's held, diagonally with two. At the top of the page it
 * opens the header (address, back, forward, reload); at the left edge, the sidebar (LocalHub's places). OK clicks.
 *
 * A computer's Browser tab can drive it too, through LocalHub (tv-web.mjs): it sends commands, and while it watches
 * this sends it small pictures of the screen so it can see where it clicks.
 */
public class BrowserActivity extends Activity {

    static final String EXTRA_URL = "url";
    private static final String HOME = "https://www.google.com/";

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newCachedThreadPool();
    private Hub hub;

    private FrameLayout root;
    private WebView web;
    private Cursor cursor;
    private LinearLayout header, rail;
    private EditText address;
    private TextView titleView;
    private View fullView;
    private WebChromeClient.CustomViewCallback fullDone;

    // Written by the cursor's own thread (its motion) and the main one (clicks, the computer's moves): volatile.
    private volatile float cx = -1, cy = -1;
    private volatile boolean up, down, left, right;
    private float speed;
    private long lastFrame;
    private volatile boolean looping;
    private boolean alive;
    private volatile boolean watched;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED, WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        hub = new Hub(new Prefs(this));

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        web = new WebView(this);
        // No layer of its own: the window is already drawn by the GPU, and on Android 7 a WebView in a hardware layer draws
        // blank into the laptop's picture (sendFrames).
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        // Handed focus while the TV isn't in touch mode (never, on a TV), a WebView moves the page's focus to its first
        // link: a click on a text box lost it to that link a moment later, and the keyboard with it.
        s.setNeedInitialFocus(false);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setSupportMultipleWindows(false);   // a page's new window opens here, in place
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String scheme = r.getUrl().getScheme();
                return scheme == null || !(scheme.equals("http") || scheme.equals("https")); // only web pages, here
            }
            @Override public void onPageStarted(WebView v, String url, Bitmap icon) { atTop = atLeft = -1; tell(true); paintHeader(); }
            @Override public void onPageFinished(WebView v, String url) { askEdges(); v.evaluateJavascript("(function(){" + EDIT_JS + "})()", null); tell(false); paintHeader(); center(); placeCursor(); }
            @Override public void doUpdateVisitedHistory(WebView v, String url, boolean reload) { tell(null); paintHeader(); }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onReceivedTitle(WebView v, String t) { tell(null); paintHeader(); }
            // A video's full screen: the video on top of everything, Back leaves it.
            @Override public void onShowCustomView(View view, CustomViewCallback done) {
                if (fullView != null) { done.onCustomViewHidden(); return; }
                fullView = view; fullDone = done;
                root.addView(view, new FrameLayout.LayoutParams(-1, -1));
                showCursor(false);
            }
            @Override public void onHideCustomView() { leaveFull(); }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        // The cursor is a window of its own, 64 px, that the system slides over the page: moving it redraws nothing of the
        // page (inside the page's window, every step made the TV composite the whole page again, ~26 ms a frame). And it
        // lives on a thread of its own, with its own frame clock: the page's frames take ~70 ms on the TV (more with a
        // video), and on the main thread every one of them held up the cursor's next step, so it jumped instead of gliding.
        cursorThread = new android.os.HandlerThread("cursor", android.os.Process.THREAD_PRIORITY_DISPLAY);
        cursorThread.start();
        ch = new Handler(cursorThread.getLooper());

        buildHeader();
        buildRail();
        setContentView(root);

        alive = true;
        open(getIntent());
        io.execute(this::listen);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        open(intent);
    }

    private void open(Intent intent) {
        String url = intent == null ? null : intent.getStringExtra(EXTRA_URL);
        if (url == null && intent != null && intent.getData() != null) url = intent.getDataString();
        String href = webUrl(url);
        if (href != null) web.loadUrl(href);
        else if (web.getUrl() == null) web.loadUrl(HOME);
    }

    private volatile boolean shown;

    @Override
    protected void onResume() {
        super.onResume();
        shown = true;
        web.onResume();
        tell(null);
    }

    @Override
    protected void onPause() {
        super.onPause();
        up = down = left = right = false;
        if (isFinishing()) closing();
    }

    @Override
    protected void onDestroy() {
        closing();
        alive = false;
        ch.post(() -> {
            try { if (cursorWm != null && cursor != null) cursorWm.removeViewImmediate(cursor); } catch (Exception ignored) { }
            cursorThread.quitSafely();
        });
        io.shutdownNow();
        try { root.removeAllViews(); web.destroy(); } catch (Exception ignored) { }
        super.onDestroy();
    }

    private boolean told;
    @Override
    protected void onStop() {
        super.onStop();
        shown = false;
        // Behind another app (Home on the remote): a computer shouldn't drive a page nobody can see. Going to a page from
        // the computer brings it back to the front, by LocalHub's usual way of opening it.
        if (!isFinishing()) gone();
        // And the page rests: a video left playing behind went on downloading (~2.7 Mbit/s) and drawing, on a TV short of
        // memory, and made everything else slow.
        try { web.evaluateJavascript("document.querySelectorAll('video,audio').forEach(function(m){try{m.pause()}catch(e){}})", null); } catch (Exception ignored) { }
        web.onPause();
    }

    private void closing() {
        if (told) return;
        told = true;
        gone();
    }

    private void gone() {
        final JSONObject o = new JSONObject();
        try { o.put("open", false); } catch (Exception ignored) { }
        new Thread(() -> { try { hub.request("POST", "/api/tv/web/state", null, o.toString().getBytes(StandardCharsets.UTF_8), 4000, null); } catch (Exception ignored) { } }).start();
    }

    /* ── the cursor: a joystick on the arrows ───────────────────────────── */

    private final class Cursor extends View {
        final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG), dot = new Paint(Paint.ANTI_ALIAS_FLAG);
        float press = 1f;
        Cursor(android.content.Context c) {
            super(c);
            ring.setStyle(Paint.Style.STROKE);
            ring.setStrokeWidth(4f);
            ring.setColor(Color.WHITE);
            ring.setShadowLayer(8f, 0, 2f, 0x99000000);
            dot.setColor(0xCCFFFFFF);
            dot.setShadowLayer(6f, 0, 1f, 0x88000000);
            setLayerType(View.LAYER_TYPE_SOFTWARE, null); // the shadows: a 64 px picture, drawn once, then only moved
        }
        @Override protected void onDraw(Canvas c) {
            float m = CURSOR / 2f, r = 22f * press;
            c.drawCircle(m, m, r, ring);
            c.drawCircle(m, m, 6f, dot);
        }
    }

    private boolean moving() { return up || down || left || right; }

    private static final int CURSOR = 64;
    private android.os.HandlerThread cursorThread;
    private Handler ch;                                   // the cursor's thread
    private WindowManager cursorWm;
    private WindowManager.LayoutParams cursorLp;
    private volatile boolean cursorShown = true;
    private boolean cursorQueued;

    /** Moves the cursor's window to (cx, cy): from any thread, done on the cursor's. Several in a frame make one move. */
    private void placeCursor() {
        if (cx < 0 || ch == null) return;
        synchronized (this) { if (cursorQueued) return; cursorQueued = true; }
        ch.post(moveCursor);
    }

    private final Runnable moveCursor = () -> {
        synchronized (this) { cursorQueued = false; }
        if (cx < 0) return;
        int x = Math.round(cx - CURSOR / 2f), y = Math.round(cy - CURSOR / 2f);
        try {
            if (cursor == null) {
                android.os.IBinder token = root.getWindowToken();
                if (token == null) return;
                cursor = new Cursor(this);
                cursorWm = (WindowManager) getSystemService(WINDOW_SERVICE);
                cursorLp = new WindowManager.LayoutParams(CURSOR, CURSOR, WindowManager.LayoutParams.TYPE_APPLICATION_PANEL,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    android.graphics.PixelFormat.TRANSLUCENT);
                cursorLp.gravity = Gravity.TOP | Gravity.START;
                cursorLp.token = token;
                cursorLp.windowAnimations = 0;
                cursorLp.x = x; cursorLp.y = y;
                cursor.setVisibility(cursorShown && (fullView == null || moving()) ? View.VISIBLE : View.INVISIBLE);
                cursorWm.addView(cursor, cursorLp);
                return;
            }
            if (cursorLp.x != x || cursorLp.y != y) { cursorLp.x = x; cursorLp.y = y; cursorWm.updateViewLayout(cursor, cursorLp); }
            int want = cursorShown && (fullView == null || moving()) ? View.VISIBLE : View.INVISIBLE;
            if (cursor.getVisibility() != want) cursor.setVisibility(want);
        } catch (Exception ignored) { }
    };

    /** The cursor shown or hidden (the sidebar, a video's full screen): from any thread. */
    private void showCursor(boolean on) {
        cursorShown = on;
        if (ch != null) ch.post(() -> { if (cursor != null) cursor.setVisibility(on && (fullView == null || moving()) ? View.VISIBLE : View.INVISIBLE); });
    }

    private void pressCursor() {
        if (ch == null) return;
        ch.post(() -> { if (cursor != null) { cursor.press = 0.7f; cursor.invalidate(); } });
        ch.postDelayed(() -> { if (cursor != null) { cursor.press = 1f; cursor.invalidate(); } }, 140);
    }

    private void center() {
        if (cx < 0 && root.getWidth() > 0) { cx = root.getWidth() / 2f; cy = root.getHeight() / 2f; }
    }

    private final Choreographer.FrameCallback frame = new Choreographer.FrameCallback() {
        @Override public void doFrame(long nanos) {
            if (!moving()) { looping = false; speed = 0; return; }
            long now = nanos / 1_000_000L;
            float dt = lastFrame == 0 ? 16f : Math.min(50f, now - lastFrame);
            lastFrame = now;
            step(dt);
            if (looping) Choreographer.getInstance().postFrameCallback(this); // the cursor thread's own clock
        }
    };

    // Pushing at the top (or left) edge of a page the WebView says can still scroll that way, but which doesn't move
    // (Wikipedia's search page after its keyboard): after a third of a second the header (or sidebar) opens anyway.
    private long stuckY, stuckX;
    // The page's own answer, which the WebView's canScroll isn't: Wikipedia's search page, no taller than the screen and
    // at the top, was said to scroll up. 1 at the edge, 0 not, -1 not known yet (a new page). Asked while the cursor
    // pushes at an edge, one question at a time; the answer is there a frame or two later.
    private volatile int atTop = -1, atLeft = -1;
    private boolean askingEdges;
    private void askEdges() {
        if (askingEdges) return;
        askingEdges = true;
        web.evaluateJavascript("(function(){var e=document.scrollingElement||document.documentElement;return (e.scrollTop<=0&&window.scrollY<=0?1:0)+','+(e.scrollLeft<=0&&window.scrollX<=0?1:0);})()", r -> {
            askingEdges = false;
            try { String[] v = r.replace("\"", "").split(","); atTop = Integer.parseInt(v[0].trim()); atLeft = Integer.parseInt(v[1].trim()); } catch (Exception ignored) { return; }
            // A short press at the edge can end before the answer comes: it still counts.
            long t = SystemClock.uptimeMillis();
            if (atTop == 1 && t - pushedUpAt < 600 && cy <= 6 && !headerOpen() && !railOpen()) { pushedUpAt = 0; stopMoving(); openHeader(); }
            else if (atLeft == 1 && t - pushedLeftAt < 600 && cx <= 6 && !headerOpen() && !railOpen()) { pushedLeftAt = 0; stopMoving(); openRail(); }
        });
    }
    private long pushedUpAt, pushedLeftAt;
    private int lastScrollY, lastScrollX;
    private boolean stuck(boolean vertical) {
        long t = SystemClock.uptimeMillis();
        int v = vertical ? web.getScrollY() : web.getScrollX();
        if (vertical) {
            if (stuckY == 0 || v != lastScrollY) { lastScrollY = v; stuckY = t; return false; }
            return t - stuckY > 330;
        }
        if (stuckX == 0 || v != lastScrollX) { lastScrollX = v; stuckX = t; return false; }
        return t - stuckX > 330;
    }

    /** An arrow pressed (main thread): the cursor's thread moves it a step at once and keeps moving it while held. */
    private void press() {
        center();
        if (ch == null) return;
        ch.post(() -> {
            if (looping) return;
            looping = true;
            lastFrame = 0;
            speed = 0.45f; // px per ms to start: about 7 px a frame
            step(16f);
            if (looping) Choreographer.getInstance().postFrameCallback(frame);
        });
    }

    // The speed climbs while held (to about 2.2 px/ms, a screen's width in under a second), and starts slow, so a tap moves
    // a little and a hold crosses the screen.
    private void step(float dt) {
        speed = Math.min(2.2f, speed + dt * 0.0022f);
        float dx = (right ? 1 : 0) - (left ? 1 : 0), dy = (down ? 1 : 0) - (up ? 1 : 0);
        if (dx != 0 && dy != 0) { dx *= 0.7071f; dy *= 0.7071f; }
        float w = root.getWidth(), h = root.getHeight(), edge = 4f;
        float nx = cx + dx * speed * dt, ny = cy + dy * speed * dt;
        float push = Math.max(8f, speed * dt * 1.6f);
        // The edges: the top opens the header once the page can't go further up, the left the sidebar; otherwise the page
        // scrolls. The page is the main thread's: the cursor's thread only says where it's pushing.
        if (ny < edge) { ny = edge; if (dy < 0) edge(0, -push); }
        else if (ny > h - edge) { ny = h - edge; if (dy > 0) edge(0, push); }
        if (nx < edge) { nx = edge; if (dx < 0) edge(-push, 0); }
        else if (nx > w - edge) { nx = w - edge; if (dx > 0) edge(push, 0); }
        // Near the top or left: find out now whether the page is at that edge, before the cursor gets there.
        boolean near = (ny < 120 && dy < 0) || (nx < 120 && dx < 0);
        boolean away = ny > edge, awayX = nx > edge;
        cx = nx; cy = ny;
        moveCursor.run();
        ui.post(() -> {
            if (away) stuckY = 0;
            if (awayX) stuckX = 0;
            if (near) askEdges();
        });
        // No hovering while the cursor moves: on a busy page (YouTube) each hover can start a preview or a highlight,
        // and each repaint of the page is ~70 ms on the TV. The page hears where the cursor is once it comes to rest.
        restHover();
    }

    // Pushes at the edges, added up between the main thread's turns so a slow page frame doesn't queue up dozens.
    private float pushX, pushY;
    private boolean pushQueued;
    private void edge(float x, float y) {
        synchronized (this) { pushX += x; pushY += y; if (pushQueued) return; pushQueued = true; }
        ui.post(() -> {
            float px, py;
            synchronized (this) { px = pushX; py = pushY; pushX = pushY = 0; pushQueued = false; }
            if (headerOpen() || railOpen()) return;
            if (py < 0) {
                askEdges();
                if (atTop != 1 && web.canScrollVertically(-1) && !stuck(true)) { pushedUpAt = SystemClock.uptimeMillis(); wheel(0, py); }
                else { stopMoving(); openHeader(); return; }
            } else if (py > 0) wheel(0, py);
            if (px < 0) {
                askEdges();
                if (atLeft != 1 && web.canScrollHorizontally(-1) && !stuck(false)) { pushedLeftAt = SystemClock.uptimeMillis(); wheel(px, 0); }
                else { stopMoving(); openRail(); }
            } else if (px > 0) wheel(px, 0);
        });
    }

    private final Runnable rested = () -> { if (!moving()) hover(); };
    private void restHover() {
        ui.removeCallbacks(rested);
        ui.postDelayed(rested, 140);
    }

    private void stopMoving() { up = down = left = right = false; looping = false; }

    /* ── what the cursor does to the page ───────────────────────────────── */

    private MotionEvent.PointerProperties[] props(int toolType) {
        MotionEvent.PointerProperties p = new MotionEvent.PointerProperties();
        p.id = 0; p.toolType = toolType;
        return new MotionEvent.PointerProperties[]{p};
    }
    private MotionEvent.PointerCoords[] coords(float x, float y, float vs, float hs) {
        MotionEvent.PointerCoords c = new MotionEvent.PointerCoords();
        c.x = x; c.y = y; c.pressure = 1f; c.size = 1f;
        if (vs != 0) c.setAxisValue(MotionEvent.AXIS_VSCROLL, vs);
        if (hs != 0) c.setAxisValue(MotionEvent.AXIS_HSCROLL, hs);
        return new MotionEvent.PointerCoords[]{c};
    }

    private void click() {
        center();
        pressCursor(); placeCursor();
        long t = SystemClock.uptimeMillis();
        float x = cx, y = cy;
        MotionEvent d = MotionEvent.obtain(t, t, MotionEvent.ACTION_DOWN, 1, props(MotionEvent.TOOL_TYPE_FINGER), coords(x, y, 0, 0), 0, 0, 1, 1, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
        MotionEvent u = MotionEvent.obtain(t, t + 40, MotionEvent.ACTION_UP, 1, props(MotionEvent.TOOL_TYPE_FINGER), coords(x, y, 0, 0), 0, 0, 1, 1, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
        if (!web.hasFocus()) web.requestFocus();
        web.dispatchTouchEvent(d);
        web.dispatchTouchEvent(u);
        d.recycle(); u.recycle();
        // A click on a text box opens the TV's keyboard at once (on its own the WebView only focuses the box, and a second
        // click opened it). A click from a computer does the same: its view shows the TV's screen, keyboard and all.
        // Some sites focus a text box of their own a moment after the click (YouTube's search opens a search screen and
        // focuses its box there), so this looks again for about a second, and stops once the keyboard is up.
        final int mine = ++clicks;
        for (int at : new int[] { 180, 450, 800, 1200 }) ui.postDelayed(() -> keyboardIfTyping(mine), at);
    }

    private int clicks, keyboardFor;

    private void keyboardIfTyping(int click) {
        if (click != clicks || keyboardFor == click || !alive) return;
        web.evaluateJavascript("(function(){" + EDIT_JS + "return ed(document.activeElement)?'edit':'';})()", r -> {
            if (r == null || !r.contains("edit") || click != clicks || keyboardFor == click) return;
            InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm == null) return;
            keyboardFor = click;
            if (!isKeyboardUp()) imm.showSoftInput(web, 0);
        });
    }

    private boolean isKeyboardUp() {
        android.graphics.Rect r = new android.graphics.Rect();
        root.getWindowVisibleDisplayFrame(r);
        return root.getRootView().getHeight() - r.height() > root.getRootView().getHeight() / 5;
    }

    private void hover() {
        long t = SystemClock.uptimeMillis();
        MotionEvent m = MotionEvent.obtain(t, t, MotionEvent.ACTION_HOVER_MOVE, 1, props(MotionEvent.TOOL_TYPE_MOUSE), coords(cx, cy, 0, 0), 0, 0, 1, 1, 0, 0, InputDevice.SOURCE_MOUSE, 0);
        web.dispatchGenericMotionEvent(m);
        m.recycle();
    }

    /** A mouse wheel where the cursor is, so the part of the page under it scrolls (a list inside a page too). Pixels. */
    private void wheel(float dxPx, float dyPx) {
        atTop = atLeft = -1; // scrolled: the page's last answer about its edges is old
        long t = SystemClock.uptimeMillis();
        // A wheel notch is about 64 px of scrolling in Chromium; the sign is the wheel's: up is positive.
        MotionEvent m = MotionEvent.obtain(t, t, MotionEvent.ACTION_SCROLL, 1, props(MotionEvent.TOOL_TYPE_MOUSE), coords(cx, cy, -dyPx / 64f, dxPx / 64f), 0, 0, 1, 1, 0, 0, InputDevice.SOURCE_MOUSE, 0);
        web.dispatchGenericMotionEvent(m);
        m.recycle();
    }

    /* ── the header and the sidebar ─────────────────────────────────────── */

    private GradientDrawable pill(int color, float radius) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(radius);
        return g;
    }

    private TextView button(String label, View.OnClickListener go) {
        TextView b = new TextView(this);
        b.setText(label);
        b.setTextColor(Color.WHITE);
        b.setTextSize(20);
        b.setGravity(Gravity.CENTER);
        b.setPadding(34, 16, 34, 16);
        b.setFocusable(true);
        b.setBackground(pill(0x00000000, 40));
        b.setOnFocusChangeListener((v, has) -> {
            v.setBackground(pill(has ? 0xFFFFFFFF : 0x00000000, 40));
            ((TextView) v).setTextColor(has ? 0xFF111215 : Color.WHITE);
        });
        b.setOnClickListener(go);
        return b;
    }

    private void buildHeader() {
        header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(18, 12, 18, 12);
        header.setBackground(pill(0xF21C1D22, 46));
        header.setElevation(16f);
        header.addView(button("‹  Back", v -> { if (web.canGoBack()) web.goBack(); }));
        header.addView(button("Forward  ›", v -> { if (web.canGoForward()) web.goForward(); }));
        header.addView(button("Reload", v -> web.reload()));

        address = new EditText(this);
        address.setSingleLine(true);
        address.setTextColor(Color.WHITE);
        address.setHintTextColor(0x99FFFFFF);
        address.setHint("Search or type an address");
        address.setTextSize(20);
        address.setPadding(30, 14, 30, 14);
        address.setImeOptions(EditorInfo.IME_ACTION_GO);
        address.setSelectAllOnFocus(true);
        address.setBackground(pill(0xFF2A2B31, 40));
        address.setOnFocusChangeListener((v, has) -> address.setBackground(pill(has ? 0xFF3A3B44 : 0xFF2A2B31, 40)));
        address.setOnEditorActionListener((v, id, e) -> {
            String href = webUrl(address.getText().toString());
            if (href != null) { web.loadUrl(href); closeHeader(); }
            return true;
        });
        LinearLayout.LayoutParams ap = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        ap.setMargins(18, 0, 18, 0);
        header.addView(address, ap);

        titleView = new TextView(this);
        titleView.setTextColor(0xB3FFFFFF);
        titleView.setTextSize(16);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        titleView.setMaxWidth(380);
        titleView.setPadding(6, 0, 18, 0);
        header.addView(titleView);
        header.addView(button("Close", v -> finish()));

        FrameLayout.LayoutParams hp = new FrameLayout.LayoutParams(-1, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP);
        hp.setMargins(40, 24, 40, 0);
        header.setVisibility(View.GONE);
        root.addView(header, hp);
    }

    private void paintHeader() {
        if (address == null) return;
        if (!address.hasFocus()) address.setText(web.getUrl() == null ? "" : web.getUrl());
        titleView.setText(web.getTitle() == null ? "" : web.getTitle());
    }

    private void openHeader() {
        closeRail();
        paintHeader();
        header.setVisibility(View.VISIBLE);
        header.setAlpha(0f);
        header.setTranslationY(-40f);
        header.animate().alpha(1f).translationY(0f).setDuration(160).start();
        address.requestFocus();
    }

    private boolean headerOpen() { return header.getVisibility() == View.VISIBLE; }

    private void closeHeader() {
        if (!headerOpen()) return;
        InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(address.getWindowToken(), 0);
        header.animate().alpha(0f).translationY(-40f).setDuration(140).withEndAction(() -> header.setVisibility(View.GONE)).start();
        if (!web.hasFocus()) web.requestFocus();
        if (cy < 140) { cy = 160; placeCursor(); }
    }

    // LocalHub's own sidebar, as the TV page draws it (tv/ui/app.js RAIL and styles.css .rail): the full height of the
    // screen, the LocalHub mark and name at the top, Home to Screensaver in the middle (the computer's order: Home,
    // Browser, Assistant, Files), Sidebar and Settings at the foot,
    // icon and name on each. Up and down walk it, OK goes there (back in LocalHub), right or Back closes it.
    private static final String[][] RAIL = {
        {"home", "Home"}, {"browser", "Browser"}, {"assistant", "Assistant"}, {"files", "Files"}, {"saver", "Screensaver"},
        {"overlay", "Sidebar"}, {"settings", "Settings"},
    };
    private static final int RAIL_FOOT = 5, RAIL_W = 460;
    private final java.util.ArrayList<LinearLayout> railRows = new java.util.ArrayList<>();
    private int railSel = 1;

    private void buildRail() {
        rail = new LinearLayout(this);
        rail.setOrientation(LinearLayout.VERTICAL);
        rail.setPadding(0, 56, 0, 56);
        android.graphics.drawable.GradientDrawable bg = new android.graphics.drawable.GradientDrawable(
            android.graphics.drawable.GradientDrawable.Orientation.LEFT_RIGHT, new int[] { 0xFC0B0D13, 0xF814161C });
        bg.setCornerRadii(new float[] { 0, 0, 40, 40, 40, 40, 0, 0 });
        rail.setBackground(bg);
        rail.setElevation(24f);

        LinearLayout brand = new LinearLayout(this);
        brand.setOrientation(LinearLayout.HORIZONTAL);
        brand.setGravity(Gravity.CENTER_VERTICAL);
        android.widget.ImageView logo = new android.widget.ImageView(this);
        logo.setImageResource(R.drawable.ic_launcher);
        brand.addView(logo, new LinearLayout.LayoutParams(64, 64));
        TextView name = new TextView(this);
        name.setText("LocalHub");
        name.setTextColor(0xFFFFFFFF);
        name.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, 40);
        name.setTypeface(android.graphics.Typeface.create("sans-serif", android.graphics.Typeface.BOLD));
        name.setSingleLine(true);
        LinearLayout.LayoutParams np = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        np.leftMargin = 22;
        brand.addView(name, np);
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(-1, 64);
        bp.leftMargin = 38;
        rail.addView(brand, bp);

        LinearLayout middle = new LinearLayout(this), foot = new LinearLayout(this);
        middle.setOrientation(LinearLayout.VERTICAL);
        middle.setGravity(Gravity.CENTER_VERTICAL);
        middle.setPadding(22, 0, 22, 0);
        foot.setOrientation(LinearLayout.VERTICAL);
        foot.setPadding(22, 0, 22, 0);
        for (int i = 0; i < RAIL.length; i++) {
            LinearLayout row = railRow(i);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, 80);
            lp.topMargin = 5; lp.bottomMargin = 5;
            (i < RAIL_FOOT ? middle : foot).addView(row, lp);
            railRows.add(row);
        }
        rail.addView(middle, new LinearLayout.LayoutParams(-1, 0, 1f));
        rail.addView(foot, new LinearLayout.LayoutParams(-1, ViewGroup.LayoutParams.WRAP_CONTENT));

        FrameLayout.LayoutParams rp = new FrameLayout.LayoutParams(RAIL_W, -1, Gravity.START);
        rail.setVisibility(View.GONE);
        root.addView(rail, rp);
        paintRail();
    }

    private LinearLayout railRow(int i) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(26, 0, 26, 0);
        android.widget.ImageView ic = new android.widget.ImageView(this);
        int res = getResources().getIdentifier("rail_" + RAIL[i][0], "drawable", getPackageName());
        if (res != 0) ic.setImageDrawable(getResources().getDrawable(res, null).mutate());
        row.addView(ic, new LinearLayout.LayoutParams(40, 40));
        TextView lb = new TextView(this);
        lb.setText(RAIL[i][1]);
        lb.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, 32);
        lb.setTypeface(android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL));
        lb.setSingleLine(true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = 28;
        row.addView(lb, lp);
        final int at = i;
        row.setOnClickListener(v -> { railSel = at; pickRail(); });
        return row;
    }

    private void paintRail() {
        for (int i = 0; i < railRows.size(); i++) {
            LinearLayout row = railRows.get(i);
            boolean sel = i == railSel, here = "browser".equals(RAIL[i][0]);
            int fg = sel ? 0xFF000000 : here ? 0xFFFFFFFF : 0x9EFFFFFF;
            row.setBackground(sel ? pill(0xFFF2F2F5, 22) : null);
            ((android.widget.ImageView) row.getChildAt(0)).setColorFilter(fg, android.graphics.PorterDuff.Mode.SRC_IN);
            ((TextView) row.getChildAt(1)).setTextColor(fg);
        }
    }

    private void pickRail() {
        String id = RAIL[railSel][0];
        if ("browser".equals(id)) { closeRail(); return; }
        toLocalHub(id);
    }

    private boolean railOpen() { return rail.getVisibility() == View.VISIBLE; }

    private void openRail() {
        closeHeader();
        railSel = 1; // where you are: the browser
        paintRail();
        rail.setVisibility(View.VISIBLE);
        rail.setAlpha(1f);
        rail.setTranslationX(-RAIL_W);
        rail.animate().translationX(0f).setDuration(260).setInterpolator(new android.view.animation.DecelerateInterpolator(2f)).start();
        showCursor(false);
    }

    private void closeRail() {
        if (!railOpen()) return;
        rail.animate().translationX(-RAIL_W).setDuration(200).withEndAction(() -> rail.setVisibility(View.GONE)).start();
        if (!web.hasFocus()) web.requestFocus();
        if (cx < RAIL_W * 0.3f) cx = 140;
        showCursor(true);
        placeCursor();
    }

    private void toLocalHub(String place) {
        Intent i = new Intent(this, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        i.putExtra("button", place);
        startActivity(i);
        finish();
    }

    private void leaveFull() {
        if (fullView == null) return;
        root.removeView(fullView);
        fullView = null;
        if (fullDone != null) fullDone.onCustomViewHidden();
        fullDone = null;
        placeCursor(); // the cursor back over the page
    }

    /* ── the remote ─────────────────────────────────────────────────────── */

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        boolean dn = e.getAction() == KeyEvent.ACTION_DOWN;
        // The header and the sidebar are ordinary lists of buttons; their own keys, apart from the way out.
        if (railOpen()) {
            if (!dn) return true;
            switch (code) {
                case KeyEvent.KEYCODE_DPAD_UP: if (railSel > 0) { railSel--; paintRail(); } return true;
                case KeyEvent.KEYCODE_DPAD_DOWN: if (railSel < RAIL.length - 1) { railSel++; paintRail(); } return true;
                case KeyEvent.KEYCODE_DPAD_CENTER: case KeyEvent.KEYCODE_ENTER: case KeyEvent.KEYCODE_NUMPAD_ENTER: case KeyEvent.KEYCODE_BUTTON_A:
                    if (e.getRepeatCount() == 0) pickRail();
                    return true;
                case KeyEvent.KEYCODE_DPAD_RIGHT: case KeyEvent.KEYCODE_BACK: case KeyEvent.KEYCODE_ESCAPE: closeRail(); return true;
                default: return true;
            }
        }
        if (headerOpen()) {
            if (dn && (code == KeyEvent.KEYCODE_BACK || code == KeyEvent.KEYCODE_ESCAPE)) { closeHeader(); return true; }
            if (headerOpen() && dn && code == KeyEvent.KEYCODE_DPAD_DOWN && !address.isFocused()) { closeHeader(); return true; }
            if (headerOpen() && dn && code == KeyEvent.KEYCODE_DPAD_DOWN && address.isFocused()) { closeHeader(); return true; }
            return super.dispatchKeyEvent(e);
        }
        // While the TV's keyboard is up it gets the remote's keys itself, so the ones that reach here are the cursor's,
        // text box or not (Android goes on saying the page "accepts text" after its box loses focus, and OK went to the
        // page instead of clicking). Letters from a keyboard plugged into the TV fall through to the page below.
        switch (code) {
            // Each press moves at once (one frame's step), so even the quickest tap moves the cursor, and a tap at the top
            // or left edge opens the header or sidebar; held, the loop carries on.
            case KeyEvent.KEYCODE_DPAD_UP: up = dn; if (dn) press(); return true;
            case KeyEvent.KEYCODE_DPAD_DOWN: down = dn; if (dn) press(); return true;
            case KeyEvent.KEYCODE_DPAD_LEFT: left = dn; if (dn) press(); return true;
            case KeyEvent.KEYCODE_DPAD_RIGHT: right = dn; if (dn) press(); return true;
            case KeyEvent.KEYCODE_DPAD_CENTER: case KeyEvent.KEYCODE_ENTER: case KeyEvent.KEYCODE_NUMPAD_ENTER: case KeyEvent.KEYCODE_BUTTON_A:
                if (dn && e.getRepeatCount() == 0) click();
                return true;
            case KeyEvent.KEYCODE_MENU:
                if (dn && e.getRepeatCount() == 0) openHeader();
                return true;
            case KeyEvent.KEYCODE_MEDIA_REWIND: if (dn) wheel(0, -900); return true;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: if (dn) wheel(0, 900); return true;
            case KeyEvent.KEYCODE_BACK: case KeyEvent.KEYCODE_ESCAPE:
                if (!dn) return true;
                if (fullView != null) { leaveFull(); return true; }
                if (web.canGoBack()) { web.goBack(); return true; }
                finish();
                return true;
            default: return super.dispatchKeyEvent(e);
        }
    }

    /* ── a computer driving it, through LocalHub ────────────────────────── */

    private void tell(Boolean loading) {
        final JSONObject o = new JSONObject();
        try {
            o.put("open", shown); // behind another app it says it's gone, even when a page finishes loading there
            o.put("url", web.getUrl() == null ? "" : web.getUrl());
            o.put("title", web.getTitle() == null ? "" : web.getTitle());
            o.put("canBack", web.canGoBack());
            o.put("canForward", web.canGoForward());
            o.put("loading", loading != null ? loading : web.getProgress() < 100);
            o.put("w", root.getWidth());
            o.put("h", root.getHeight());
        } catch (Exception ignored) { }
        if (!alive) return;
        io.execute(() -> { try { hub.request("POST", "/api/tv/web/state", null, o.toString().getBytes(StandardCharsets.UTF_8), 4000, null); } catch (Exception ignored) { } });
    }

    private void listen() {
        long after = -1;
        while (alive && !Thread.currentThread().isInterrupted()) {
            try {
                final StringBuilder body = new StringBuilder();
                String path = "/api/tv/web/next?wait=25" + (after >= 0 ? "&after=" + after : "");
                int status = hub.request("GET", path, null, null, 30_000, body::append);
                if (status == 200 && body.length() > 0) {
                    JSONObject j = new JSONObject(body.toString());
                    after = j.optLong("seq", after);
                    // A hub that started again doesn't know where this is.
                    if (j.optBoolean("hello", false)) ui.post(() -> { if (alive && !isFinishing() && hasWindowFocus()) tell(null); });
                    boolean w = j.optBoolean("watch", false);
                    if (w && !watched) { watched = true; io.execute(this::sendFrames); }
                    watched = w;
                    JSONArray cmds = j.optJSONArray("cmds");
                    if (cmds != null) for (int i = 0; i < cmds.length(); i++) { final JSONObject c = cmds.getJSONObject(i); ui.post(() -> run(c)); }
                } else if (status != 204) Thread.sleep(2000);
            } catch (InterruptedException e) {
                return;
            } catch (Exception e) {
                try { Thread.sleep(3000); } catch (InterruptedException ie) { return; }
            }
        }
    }

    private void run(JSONObject c) {
        if (!alive) return;
        center();
        float w = root.getWidth(), h = root.getHeight();
        switch (c.optString("type")) {
            case "go": { String href = webUrl(c.optString("url")); if (href != null) { closeHeader(); closeRail(); web.loadUrl(href); } break; }
            case "back": if (fullView != null) leaveFull(); else if (web.canGoBack()) web.goBack(); break;
            case "forward": if (web.canGoForward()) web.goForward(); break;
            case "reload": web.reload(); break;
            case "close": finish(); break;
            case "move": cx = (float) c.optDouble("x", 0.5) * w; cy = (float) c.optDouble("y", 0.5) * h; placeCursor(); restHover(); break;
            case "tap": cx = (float) c.optDouble("x", 0.5) * w; cy = (float) c.optDouble("y", 0.5) * h; placeCursor(); closeHeader(); closeRail(); click(); break;
            case "scroll":
                if (c.has("x")) { cx = (float) c.optDouble("x") * w; cy = (float) c.optDouble("y") * h; placeCursor(); }
                wheel(c.optInt("dx"), c.optInt("dy"));
                break;
            case "key": key(c.optString("key"), c.optBoolean("shift")); break;
            case "text":
                web.evaluateJavascript("(function(t){" + EDIT_JS + "if(!a)return;if(!document.execCommand('insertText',false,t)&&'value' in a){a.value+=t;a.dispatchEvent(new Event('input',{bubbles:true}));}})(" + JSONObject.quote(c.optString("text")) + ")", null);
                break;
            default: break;
        }
    }

    // The text box a computer is typing in: the one with focus, or the last one that had it (a key from afar can leave the
    // page without focus). Watching for it is set up on each page. Leaves it in a, or a null.
    private static final String EDIT_JS =
        "var ed=function(e){return !!e&&(e.isContentEditable||e.tagName=='TEXTAREA'||(e.tagName=='INPUT'&&!/^(button|submit|checkbox|radio|range|color|file|image|reset|hidden)$/i.test(e.type)));};" +
        "if(!window.__lhT){window.__lhT=1;document.addEventListener('focusin',function(e){if(ed(e.target))window.__lhEd=e.target;},true);" +
        "document.addEventListener('pointerdown',function(e){if(!ed(e.target))window.__lhEd=null;},true);}" +
        "var a=document.activeElement;if(!ed(a)){a=window.__lhEd;if(ed(a)&&document.contains(a))a.focus();else a=null;}";

    // Keys from a computer. In a text box they're done in the page itself (the WebView drops a made-up key there when the TV's
    // own keyboard isn't up); anywhere else they go to the page as the remote's would.
    private void key(String name, boolean shift) {
        String js = "(function(k,sh){" + EDIT_JS + "if(!a)return 'native';" +
            "var kc={Enter:13,Backspace:8,Delete:46,Tab:9,Escape:27,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,PageUp:33,PageDown:34,Home:36,End:35,' ':32}[k]||0;" +
            "var o={key:k,code:k==' '?'Space':k,keyCode:kc,which:kc,shiftKey:sh,bubbles:true,cancelable:true};" +
            "var go=a.dispatchEvent(new KeyboardEvent('keydown',o));" +
            "if(go){if(k=='Enter'){if(a.tagName=='INPUT'){var f=a.form;if(f){if(f.requestSubmit)f.requestSubmit();else{var b=f.querySelector('[type=submit],button:not([type])');if(b)b.click();else f.submit();}}}" +
            "else if(!document.execCommand('insertLineBreak'))document.execCommand('insertText',false,'\\n');}" +
            "else if(k=='Backspace')document.execCommand('delete');else if(k=='Delete')document.execCommand('forwardDelete');" +
            "else if(k==' ')document.execCommand('insertText',false,' ');else if(k=='Escape')a.blur();" +
            "else if(/^(ArrowLeft|ArrowRight|Home|End)$/.test(k)&&a.setSelectionRange&&a.selectionStart!=null){var p=a.selectionStart,n=a.value.length;" +
            "p=k=='ArrowLeft'?Math.max(0,p-1):k=='ArrowRight'?Math.min(n,p+1):k=='Home'?0:n;try{a.setSelectionRange(p,p);}catch(x){}}" +
            "else return 'native';}" +
            "a.dispatchEvent(new KeyboardEvent('keyup',o));return 'done';})(" + JSONObject.quote(name) + "," + shift + ")";
        web.evaluateJavascript(js, r -> { if (r != null && r.contains("native")) nativeKey(name, shift); });
    }

    private void nativeKey(String name, boolean shift) {
        int code;
        switch (name) {
            case "Enter": code = KeyEvent.KEYCODE_ENTER; break;
            case "Backspace": code = KeyEvent.KEYCODE_DEL; break;
            case "Delete": code = KeyEvent.KEYCODE_FORWARD_DEL; break;
            case "Tab": code = KeyEvent.KEYCODE_TAB; break;
            case "Escape": code = KeyEvent.KEYCODE_ESCAPE; break;
            case "ArrowLeft": code = KeyEvent.KEYCODE_DPAD_LEFT; break;
            case "ArrowRight": code = KeyEvent.KEYCODE_DPAD_RIGHT; break;
            case "ArrowUp": code = KeyEvent.KEYCODE_DPAD_UP; break;
            case "ArrowDown": code = KeyEvent.KEYCODE_DPAD_DOWN; break;
            case "PageUp": code = KeyEvent.KEYCODE_PAGE_UP; break;
            case "PageDown": code = KeyEvent.KEYCODE_PAGE_DOWN; break;
            case "Home": code = KeyEvent.KEYCODE_MOVE_HOME; break;
            case "End": code = KeyEvent.KEYCODE_MOVE_END; break;
            case " ": code = KeyEvent.KEYCODE_SPACE; break;
            default: return;
        }
        long t = SystemClock.uptimeMillis();
        int meta = shift ? KeyEvent.META_SHIFT_ON : 0;
        if (!web.hasFocus()) web.requestFocus();
        // Straight to the page, past this activity's own handling of the arrows.
        web.dispatchKeyEvent(new KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0, meta));
        web.dispatchKeyEvent(new KeyEvent(t, t + 30, KeyEvent.ACTION_UP, code, 0, meta));
    }

    /** Pictures of the screen, about eight a second, for as long as a computer watches. PixelCopy is the GPU's copy, so the
     *  page itself keeps its frame rate, and a playing video is in the picture too. */
    private void sendFrames() {
        final Bitmap[] bmp = {Bitmap.createBitmap(android.os.Build.VERSION.SDK_INT >= 26 ? 960 : 800, android.os.Build.VERSION.SDK_INT >= 26 ? 540 : 450, Bitmap.Config.ARGB_8888)};
        try {
            while (alive && watched && !Thread.currentThread().isInterrupted()) {
                long started = SystemClock.uptimeMillis();
                final Object lock = new Object();
                final boolean[] ok = {false, false};
                ui.post(() -> {
                    try {
                        if (root.getWidth() == 0) throw new IllegalStateException();
                        if (android.os.Build.VERSION.SDK_INT >= 26) {
                            PixelCopy.request(getWindow(), bmp[0], r -> { synchronized (lock) { ok[0] = r == PixelCopy.SUCCESS; ok[1] = true; lock.notifyAll(); } }, ui);
                        } else {
                            // Fire OS 6 (Android 7.1) has no PixelCopy of a window: the view tree drawn into the small picture
                            // instead, cursor and all. A video's own surface isn't in it, but the page around it is.
                            Canvas c = new Canvas(bmp[0]);
                            c.drawColor(Color.BLACK);
                            c.scale(bmp[0].getWidth() / (float) root.getWidth(), bmp[0].getHeight() / (float) root.getHeight());
                            root.draw(c);
                            synchronized (lock) { ok[0] = true; ok[1] = true; lock.notifyAll(); }
                        }
                    } catch (Throwable e) { synchronized (lock) { ok[1] = true; lock.notifyAll(); } }
                });
                synchronized (lock) { long until = SystemClock.uptimeMillis() + 1000; while (!ok[1] && SystemClock.uptimeMillis() < until) lock.wait(200); }
                if (ok[0]) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream(80_000);
                    bmp[0].compress(Bitmap.CompressFormat.JPEG, 72, out);
                    hub.request("POST", "/api/tv/web/frame", "image/jpeg", out.toByteArray(), 4000, null);
                }
                // Drawn on the TV's own thread before Android 8, so fewer a second there: the page on the TV stays smooth.
                long rest = (android.os.Build.VERSION.SDK_INT >= 26 ? 125 : 200) - (SystemClock.uptimeMillis() - started);
                if (rest > 0) Thread.sleep(rest);
            }
        } catch (Throwable ignored) {
        } finally {
            bmp[0].recycle();
        }
    }

    /** Words are a search, a bare name is a site; only web pages. */
    static String webUrl(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        String href;
        if (s.matches("(?i)^[a-z][a-z0-9+.-]*:.*")) href = s;
        else if (s.matches("(?i)^[^\\s/]+\\.[a-z]{2,}(/.*|:.*)?$") || s.matches("(?i)^localhost(:.*|/.*)?$")) href = "https://" + s;
        else {
            try { href = "https://www.google.com/search?q=" + URLEncoder.encode(s, "UTF-8"); } catch (Exception e) { return null; }
        }
        Uri u = Uri.parse(href);
        String sc = u.getScheme();
        if (sc == null || !(sc.equalsIgnoreCase("http") || sc.equalsIgnoreCase("https"))) return null;
        if (u.getUserInfo() != null) return null;
        return href;
    }
}
