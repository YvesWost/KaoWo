/* KaoWo 主题配色（单主题色派生 + 逐项微调 + 服务端持久化）
 *
 * 配色分两层：
 *  1) 基础规则：整套配色只由一个主题色 accent 派生（默认 #1a6fd4）。
 *     浅色基底是纯白 #FFFFFF，深色基底是纯黑 #000000，反向基底就是另一个极端。
 *     混合采用逐通道线性插值 mixOver(base, accent, t) = base + (accent - base) * t，
 *     不走其他感知色彩空间，所以「8% 的主题色」就是通道上严格的 8%。
 *     角色比例：
 *       页面 background      = 基底混 8% accent
 *       卡片 surface         = 基底混 16% accent
 *       内层 surfaceVariant  = 基底混 20% accent（行 / 卡片里的按钮）
 *       悬浮 hover           = 卡片表面混主题色（深色 10% / 浅色 7%）
 *       第三层 surface3      = 基底混 24% accent
 *      描边 outline         = 基底混 35% accent
 *       弱描边 outlineVariant= 基底混 30% accent
 *       选中填充 selectedFill= 卡片表面混主题色半透明（深色 18% / 浅色 10%）
 *       选中框 selectedFrame = 提亮主题色半透明（深色 50% / 浅色 40%）
 *       文字 onBackground    = accent 混 80% 反向基底
 *       次文字 ink-2         = onBackground 混 22% 基底
 *       弱文字 ink-3         = onBackground 混 36% 基底
 *       secondary            = 深色 accent 混 25% 白 / 浅色 accent 混 25% 黑
 *       onPrimary            = accent 相对亮度 > 0.18 ? #12081F : #FFFFFF
 *       页面水洗 washTop     = background 混 3% 反向基底
 *       页面水洗 washFoot    = background 混黑（深色 12% / 浅色 6%）
 *     网页表现层补强：
 *       卡片叠白-alpha 高光渐变 + 细白边，页面叠主题色径向氛围光与玻璃顶栏；
 *       选中 / 悬停 / 边框用半透明主题色，暗色下过暗的主题色会把高亮色提亮一档，保证选中框可见。
 *  2) 逐项微调：保留单独的「背景色 / 字体色 / 背景染色强度」覆盖能力。
 *     - 未单独指定背景：背景与卡片表面按上面的规则比例 × 染色强度（100% = 规则原值）。
 *     - 单独指定背景：页面使用指定色，卡片 / 内层 / 悬浮面在指定背景上向 accent 混色；
 *       选中填充、选中框与悬停仍按当前表面混主题色，保证高亮仍然清楚。
 *     - 未单独指定字体色：按规则派生；若自定义背景导致对比度偏低，自动改用黑或白保证可读。
 *     - 单独指定字体色：次文字 / 弱文字由该色向卡片表面混 28% / 44%。
 *     - 背景水洗渐变、卡片玻璃高光、细边、选中填充与选中框始终参与计算，不因逐项调色而丢失。
 *
 * 红 / 黄 / 绿 对错色与警告色是功能色，不参与派生，保持固定。
 *
 * 持久化（跨浏览器 / 多端口 / 不同访问地址共享）：
 *  - 权威源是服务端 data/theme-user.json，经相对路径 /api/theme 读写。
 *  - 启动即 GET 覆盖本地；每次改动防抖 POST 推送；定时 + 切回页面时轮询，按 rev 跟随其他端。
 *  - localStorage 只做首帧防闪与离线降级缓存：exam-ui:palette 存状态，
 *    exam-ui:theme 只存 base，供页面头部脚本在 CSS 加载前先定 data-theme。
 *  - 出厂默认色与预设色板来自 static/theme.json；读不到时用内置兜底。
 *
 * 设计约束（勿破坏）：
 *  - 不 fetch 任何考试接口，与作答缓存 exam:<sid>、题库、会话数据无关。
 *  - 零外部依赖；state 字段：{ base, accent, bg, text, strength }，null 表示按规则派生。
 */
(function () {
  "use strict";

  // ---------------------------------------------------------------- 内置兜底配置
  var DEFAULTS = {
    defaultAccent: "#1a6fd4",
    contrast: 4.5,        // 文字 / 卡片最小对比度提示线（WCAG AA 正文 4.5:1）
    presets: [
      "#1a6fd4", "#0891b2", "#0d9488", "#059669", "#65a30d", "#ca8a04",
      "#ea580c", "#dc2626", "#db2777", "#9333ea", "#4f46e5", "#475569"
    ]
  };

  // 由本模块接管的 CSS 变量（每次刷新全量重写）
  var MANAGED = [
    "--bg", "--surface", "--surface-2", "--surface-3", "--hover-bg",
    "--wash-top", "--wash-foot", "--glow-1", "--glow-2",
    "--card-hi", "--card-lo", "--row-bg", "--topbar-top", "--topbar-bot",
    "--ink", "--ink-2", "--ink-3",
    "--blue", "--blue-dark", "--blue-soft", "--blue-grad", "--blue-hover",
    "--blue-cell-border", "--blue-ring", "--on-primary",
    "--accent-strong", "--accent-soft", "--accent-line", "--accent-text",
    "--btn-bg", "--btn-glow",
    "--line", "--line-strong", "--line-dot", "--sep", "--ring-track",
    "--sel-fill", "--sel-frame",
    "--scroll-thumb", "--scroll-thumb-hover",
    "--lg-done-bg", "--lg-done-bd", "--lg-todo-bd"
  ];

  var API = "/api/theme";          // 相对路径：任意 host / 端口都指向同一服务端文件
  var PUSH_DELAY = 350;            // 改动后防抖推送（ms）
  var POLL_MS = 3000;              // 轮询间隔（跟随其他浏览器 / 标签页的改动）

  var PALETTE_KEY = "exam-ui:palette";
  var THEME_KEY = "exam-ui:theme";
  var cfg = null;
  var state = null;       // { base, accent|null, bg|null, text|null, strength|null }
  var lastVars = null;
  var eff = null;         // 派生结果摘要 { bg, surface, ink, accent, onPrimary, selFill, selFrame, washTop, washFoot }
  var open = false;
  var pop = null;

  var knownRev = 0;
  var dirty = false;
  var pushTimer = null;
  var appliedVars = {};   // 上一次写到根节点的变量值，预览时只改有变化的
  var rafId = 0;          // 拖动取色 / 滑杆时把预览合并到每帧一次
  var readoutRefs = null; // 调色盘读数节点缓存，避免每帧重建 innerHTML

  // ---------------------------------------------------------------- 颜色工具
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function hex2rgb(hex) {
    var s = String(hex == null ? "" : hex).trim().replace(/^#/, "");
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }
  function isHex(h) { return !!hex2rgb(h); }
  function rgb2hex(c) {
    function h(v) {
      var s = Math.round(clamp(v, 0, 255)).toString(16);
      return s.length === 1 ? "0" + s : s;
    }
    return "#" + h(c[0]) + h(c[1]) + h(c[2]);
  }
  function toHex6(h) { var c = hex2rgb(h); return c ? rgb2hex(c) : DEFAULTS.defaultAccent; }
  // 逐通道线性混合，t 为 0..1
  function mixOver(base, accent, t) {
    t = clamp(t, 0, 1);
    return [
      base[0] + (accent[0] - base[0]) * t,
      base[1] + (accent[1] - base[1]) * t,
      base[2] + (accent[2] - base[2]) * t
    ];
  }
  // sRGB 线性化后的相对亮度
  function luminance(c) {
    function f(v) {
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  }
  function contrast(a, b) {
    var la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function rgba(c, alpha) {
    return "rgba(" + Math.round(c[0]) + "," + Math.round(c[1]) + "," + Math.round(c[2]) + "," + alpha + ")";
  }
  function bestText(bg) {
    return contrast([0, 0, 0], bg) >= contrast([255, 255, 255], bg) ? "#000000" : "#ffffff";
  }

  // ---------------------------------------------------------------- 配色计算
  function effectiveStrength() {
    return state.strength == null ? 1 : clamp(state.strength, 0, 1);
  }

  function compute() {
    var dark = state.base === "dark";
    var accentHex = state.accent || cfg.defaultAccent;
    var A = hex2rgb(accentHex) || hex2rgb(DEFAULTS.defaultAccent);
    var B = dark ? [0, 0, 0] : [255, 255, 255];       // 基底：深色纯黑 / 浅色纯白
    var O = dark ? [255, 255, 255] : [0, 0, 0];       // 反向基底
    var k = effectiveStrength();
    function mixB(t) { return mixOver(B, A, t); }
    var bgCustom = state.bg ? hex2rgb(state.bg) : null;
    var textCustom = state.text ? hex2rgb(state.text) : null;

    // 深色下过暗的主题色（相对亮度 < 0.12）先把高亮色向白提亮一档，只用于选中 /
    // 悬停 / 描边 / 强调字，不改 --blue 本身与主按钮，避免暗色选深绿时高亮糊成一片
    var edgeA = A;
    if (dark && luminance(A) < 0.12) {
      edgeA = mixOver(A, [255, 255, 255], 0.30);
    }

    // ---- 1. 页面与表面：未指定背景走规则比例，指定背景则以背景为锚点向 accent 递进 ----
    var background, surface, surfaceVariant, surface3, hoverBg;
    if (bgCustom) {
      background = bgCustom;
      surface = mixOver(background, A, 0.12);
      surfaceVariant = mixOver(background, A, 0.18);
      surface3 = mixOver(background, A, 0.24);
    } else {
      background = mixB(0.08 * k);
      surface = mixB(0.16 * k);
      surfaceVariant = mixB(0.20 * k);
      surface3 = mixB(0.24 * k);
    }
    hoverBg = mixOver(surface, edgeA, dark ? 0.10 : 0.07);

    // ---- 2. 表面叠层：行底色用白-alpha 提亮，暗 / 浅主题都有层次 ----
    var rowBg = dark ? mixOver(surface, [255, 255, 255], 0.040)
                     : mixOver(surface, [255, 255, 255], 0.42);
    var outlineVariant = mixOver(bgCustom || B, A, 0.30);

    // ---- 3. 主色系 / 半透明高亮 ----
    var onPrimary = luminance(A) > 0.18 ? [0x12, 0x08, 0x1f] : [255, 255, 255];
    var accentText = dark ? mixOver(A, [255, 255, 255], 0.55)
                          : mixOver(A, [0, 0, 0], 0.32);
    var accentSoft = rgba(edgeA, dark ? 0.18 : 0.10);
    var accentLine = rgba(edgeA, dark ? 0.48 : 0.38);
    var selFill = rgba(edgeA, dark ? 0.18 : 0.10);
    var selFrame = rgba(edgeA, dark ? 0.50 : 0.40);
    var secondary = dark
      ? mixOver(A, [255, 255, 255], 0.25)
      : mixOver(A, [0, 0, 0], 0.25);
    var blueHover = dark ? mixOver(A, [255, 255, 255], 0.12)
                         : mixOver(A, [0, 0, 0], 0.10);
    var glow2Color = dark ? mixOver(A, [255, 255, 255], 0.32)
                          : mixOver(A, [255, 255, 255], 0.35);
    var topbarTint = dark ? surface : mixOver(surface, [255, 255, 255], 0.30);

    // ---- 4. 文字：未指定字体色按规则派生；自定义背景导致对比不足时兜底为黑 / 白 ----
    var onBackground, ink2, ink3;
    if (textCustom) {
      onBackground = textCustom;
      ink2 = mixOver(onBackground, surface, 0.28);
      ink3 = mixOver(onBackground, surface, 0.44);
    } else {
      onBackground = mixOver(A, O, 0.80);
      ink2 = mixOver(onBackground, B, 0.22);
      ink3 = mixOver(onBackground, B, 0.36);
      if (bgCustom && contrast(onBackground, surface) < cfg.contrast) {
        onBackground = hex2rgb(bestText(surface));
        ink2 = mixOver(onBackground, surface, 0.22);
        ink3 = mixOver(onBackground, surface, 0.36);
      }
    }

    // ---- 5. 页面顶部 / 底部水洗（随实际背景变化） ----
    var washTop = mixOver(background, dark ? [255, 255, 255] : [0, 0, 0], 0.030);
    var washFoot = mixOver(background, [0, 0, 0], dark ? 0.120 : 0.060);

    // 选中 / 选中框的实色近似（调色盘读数用；页面 CSS 实际用半透明叠加）
    var selFillSolid = mixOver(surface, edgeA, dark ? 0.18 : 0.10);
    var selFrameSolid = mixOver(surface, edgeA, dark ? 0.50 : 0.40);

    var out = {};
    // 表面层次
    out["--bg"] = rgb2hex(background);
    out["--surface"] = rgb2hex(surface);
    out["--surface-2"] = rgb2hex(surfaceVariant);
    out["--surface-3"] = rgb2hex(surface3);
    out["--hover-bg"] = rgb2hex(hoverBg);
    out["--row-bg"] = rgb2hex(rowBg);
    out["--wash-top"] = rgb2hex(washTop);
    out["--wash-foot"] = rgb2hex(washFoot);
    out["--glow-1"] = rgba(edgeA, dark ? 0.22 : 0.12);
    out["--glow-2"] = rgba(glow2Color, dark ? 0.10 : 0.07);
    out["--card-hi"] = dark ? "rgba(255,255,255,.055)" : "rgba(255,255,255,.62)";
    out["--card-lo"] = dark ? "rgba(255,255,255,.018)" : "rgba(255,255,255,.18)";
    out["--topbar-top"] = rgba(topbarTint, dark ? 0.88 : 0.86);
    out["--topbar-bot"] = rgba(topbarTint, dark ? 0.70 : 0.64);
    // 文字
    out["--ink"] = rgb2hex(onBackground);
    out["--ink-2"] = rgb2hex(ink2);
    out["--ink-3"] = rgb2hex(ink3);
    // 高亮 / 主色系
    out["--accent-strong"] = rgb2hex(edgeA);
    out["--accent-soft"] = accentSoft;
    out["--accent-line"] = accentLine;
    out["--accent-text"] = rgb2hex(accentText);
    out["--blue"] = rgb2hex(A);
    out["--blue-dark"] = rgb2hex(accentText);
    out["--blue-soft"] = accentSoft;
    out["--blue-grad"] = rgb2hex(secondary);
    out["--blue-hover"] = rgb2hex(blueHover);
    out["--blue-cell-border"] = accentLine;
    out["--blue-ring"] = rgba(edgeA, dark ? 0.30 : 0.20);
    out["--on-primary"] = rgb2hex(onPrimary);
    // 描边 / 分隔 / 轨道：暗色白-alpha、浅色深色-alpha 的细线，不随主题色变脏
    if (dark) {
      out["--line"] = "rgba(255,255,255,.075)";
      out["--line-strong"] = "rgba(255,255,255,.14)";
      out["--line-dot"] = "rgba(255,255,255,.28)";
      out["--sep"] = "rgba(255,255,255,.10)";
    } else {
      out["--line"] = "rgba(18,42,74,.10)";
      out["--line-strong"] = "rgba(18,42,74,.18)";
      out["--line-dot"] = "rgba(18,42,74,.32)";
      out["--sep"] = "rgba(18,42,74,.12)";
    }
    out["--ring-track"] = rgb2hex(surfaceVariant);
    // 选中态（半透明主题色，叠在卡片 / 行底色上）
    out["--sel-fill"] = selFill;
    out["--sel-frame"] = selFrame;
    // 按钮 / 滚动条
    out["--btn-bg"] = dark ? "rgba(255,255,255,.055)" : "rgba(255,255,255,.55)";
    out["--btn-glow"] = rgba(edgeA, dark ? 0.36 : 0.26);
    out["--scroll-thumb"] = rgba(edgeA, dark ? 0.38 : 0.30);
    out["--scroll-thumb-hover"] = rgba(edgeA, dark ? 0.58 : 0.46);
    // 答题卡图例（实色近似）
    out["--lg-done-bg"] = rgb2hex(selFillSolid);
    out["--lg-done-bd"] = rgb2hex(selFrameSolid);
    out["--lg-todo-bd"] = rgb2hex(outlineVariant);

    eff = {
      bg: out["--bg"],
      surface: out["--surface"],
      ink: out["--ink"],
      accent: out["--blue"],
      onPrimary: out["--on-primary"],
      selFill: out["--lg-done-bg"],
      selFrame: out["--lg-done-bd"],
      accentText: out["--accent-text"],
      washTop: out["--wash-top"],
      washFoot: out["--wash-foot"]
    };
    out.__contrast = contrast(onBackground, surface);
    out.__ink = eff.ink;
    out.__surface = eff.surface;
    out.__eff = eff;
    return out;
  }

  // ---------------------------------------------------------------- 应用
  function applyVars(v) {
    var s = document.documentElement.style;
    for (var i = 0; i < MANAGED.length; i++) {
      var k = MANAGED[i];
      var val = v[k] == null ? null : String(v[k]);
      if (appliedVars[k] === val) continue;
      if (val == null) s.removeProperty(k);
      else s.setProperty(k, val);
      appliedVars[k] = val;
    }
  }

  function refresh() {
    var v = compute();
    lastVars = v;
    applyVars(v);
    if (open) { updateReadout(); syncInputs(); }
  }

  // 实时预览合并到每帧一次：拖动取色器 / 滑杆时高频 input 事件只改 state，
  // 真正算色板 + 写变量 + 刷读数最多每帧执行一次
  function queueRefresh() {
    if (rafId) return;
    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
    rafId = raf(function () {
      rafId = 0;
      refresh();
    });
  }

  function applyBase() {
    var b = state.base === "dark" ? "dark" : "light";
    if (document.documentElement.dataset.theme !== b) {
      document.documentElement.dataset.theme = b;
    }
    try { localStorage.setItem(THEME_KEY, b); } catch (e) {}
  }

  // ---------------------------------------------------------------- 配置 / 持久化
  function mergeDefaults(d) {
    var o = JSON.parse(JSON.stringify(DEFAULTS));
    if (!d || typeof d !== "object") return o;
    if (typeof d.contrast === "number") o.contrast = clamp(d.contrast, 3, 21);
    if (isHex(d.defaultAccent)) o.defaultAccent = toHex6(d.defaultAccent);
    if (Array.isArray(d.presets) && d.presets.length) {
      var p = d.presets.filter(isHex).map(toHex6);
      if (p.length) o.presets = p;
    }
    return o;
  }
  // 规范化 state：只保留合法字段；有单独背景时染色强度不参与，存 null
  function normalizeState(raw) {
    var s = { base: null, accent: null, bg: null, text: null, strength: null };
    if (raw && typeof raw === "object") {
      if (raw.base === "dark" || raw.base === "light") s.base = raw.base;
      if (isHex(raw.accent)) s.accent = toHex6(raw.accent);
      if (isHex(raw.bg)) s.bg = toHex6(raw.bg);
      if (isHex(raw.text)) s.text = toHex6(raw.text);
      if (!s.bg && typeof raw.strength === "number") {
        s.strength = clamp(raw.strength, 0, 1);
      }
    }
    if (!s.base) {
      var t = null;
      try { t = localStorage.getItem(THEME_KEY); } catch (e) {}
      s.base = (t === "dark" || t === "light") ? t
        : (document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    }
    return s;
  }
  function stateKey(s) {
    return [s.base, s.accent || "", s.bg || "", s.text || "",
      s.strength == null ? "" : Number(s.strength).toFixed(4)].join("|");
  }
  function load() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(PALETTE_KEY) || "null"); } catch (e) {}
    state = normalizeState(raw);
  }
  function cacheLocal() {
    try { localStorage.setItem(PALETTE_KEY, JSON.stringify(state)); } catch (e) {}
    try { localStorage.setItem(THEME_KEY, state.base); } catch (e) {}
  }
  function persist() {
    schedulePush();
  }
  function loadConfig() {
    try {
      fetch("/static/theme.json", { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || typeof d !== "object") return;
          cfg = mergeDefaults(d);
          refresh();
          if (open && document.body) renderPalette();
        })
        .catch(function () {});
    } catch (e) {}
  }

  // ---- 服务端权威源：启动拉取 / 改动推送 / 轮询跟随 ----
  function schedulePush() {
    dirty = true;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(pushNow, PUSH_DELAY);
  }
  function pushNow() {
    pushTimer = null;
    if (dirty) cacheLocal();
    var snap = stateKey(state);
    try {
      fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ state: state })
      }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || typeof d !== "object") return;
          if (typeof d.rev === "number") knownRev = Math.max(knownRev, d.rev);
          if (stateKey(state) === snap) dirty = false;
          else schedulePush();
        })
        .catch(function () {});
    } catch (e) {}
  }
  function applyRemote(remote) {
    state = normalizeState(remote);
    dirty = false;
    cacheLocal();
    applyBase();
    refresh();
  }
  function loadRemote() {
    try {
      fetch(API, { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || typeof d !== "object") return;
          if (typeof d.rev === "number") knownRev = d.rev;
          var hasServer = d.state && typeof d.state === "object" && Object.keys(d.state).length > 0;
          if (hasServer) {
            applyRemote(d.state);
          } else if (state.accent || state.bg || state.text || state.strength != null) {
            schedulePush();
          } else {
            applyRemote(d.state);
          }
        })
        .catch(function () {});
    } catch (e) {}
  }
  function pollOnce() {
    try {
      fetch(API, { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || typeof d !== "object" || typeof d.rev !== "number") return;
          if (d.rev === knownRev) return;
          var remote = normalizeState(d.state);
          var rk = stateKey(remote);
          if (dirty || pushTimer) return;
          knownRev = d.rev;
          if (rk === stateKey(state)) return;
          applyRemote(remote);
        })
        .catch(function () {});
    } catch (e) {}
  }
  function startPolling() {
    setInterval(pollOnce, POLL_MS);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) pollOnce(); });
    window.addEventListener("focus", pollOnce);
  }

  // ---------------------------------------------------------------- 状态变更
  // 切明暗基底：保留 accent，清掉背景 / 字体 / 染色强度的单独覆盖，回到该基底的规则派生
  function setBase(b) {
    state.base = b === "dark" ? "dark" : "light";
    state.bg = state.text = null;
    state.strength = null;
    persist();
    applyBase();
    refresh();
    if (open && document.body) renderPalette();
  }
  // 逐项设置：name = accent | bg | text；hex 为 null 表示恢复规则派生
  function setSlot(name, hex) {
    if (hex != null && !isHex(hex)) return;
    var next = hex == null ? null : toHex6(hex);
    if (state[name] === next) return;
    state[name] = next;
    if (name === "bg") state.strength = null;  // 单独背景优先，染色强度回到默认
    persist();
    queueRefresh();
  }
  function setStrength(v) {
    var next = clamp(v, 0, 1);
    if (state.strength === next) return;
    state.strength = next;
    persist();
    queueRefresh();
  }
  function autoFixText() {
    var surf = eff ? eff.surface : "#ffffff";
    setSlot("text", bestText(hex2rgb(surf)));
  }
  function clearAll() {
    state.accent = state.bg = state.text = null;
    state.strength = null;
    persist();
    refresh();
    if (open && document.body) renderPalette();
  }

  // ---------------------------------------------------------------- 调色盘 UI
  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement("div");
    pop.id = "kw-palette";
    document.body.appendChild(pop);
    return pop;
  }
  function readoutInfo() {
    var ink = lastVars ? lastVars.__ink : "#000000";
    var surf = lastVars ? lastVars.__surface : "#ffffff";
    var c = contrast(hex2rgb(ink), hex2rgb(surf));
    return { ink: ink, surface: surf, c: c, ok: c >= cfg.contrast };
  }
  function updateReadout() {
    var el = document.getElementById("kw-contrast");
    if (!el || !lastVars) return;
    if (!readoutRefs || readoutRefs.el !== el) {
      readoutRefs = { el: el };
      [].forEach.call(el.querySelectorAll("[data-ro]"), function (n) {
        readoutRefs[n.getAttribute("data-ro")] = n;
      });
    }
    var info = readoutInfo();
    var e = lastVars.__eff;
    var cls = "kw-contrast" + (info.ok ? " ok" : " bad");
    if (el.className !== cls) el.className = cls;
    function setText(key, text) {
      var n = readoutRefs[key];
      if (n && n.textContent !== text) n.textContent = text;
    }
    setText("bg", e.bg);
    setText("surface", e.surface);
    setText("ink", e.ink);
    setText("accent", e.accent);
    setText("accentText", e.accentText);
    setText("selFill", e.selFill);
    setText("selFrame", e.selFrame);
    setText("wash", e.washTop + " → " + e.washFoot);
    setText("ratio", info.c.toFixed(2) + ":1");
    setText("mark", info.ok ? "✓" : "⚠");
    var sv = document.getElementById("kw-strength-val");
    if (sv) {
      var pctText = Math.round(effectiveStrength() * 100) + "%";
      if (sv.textContent !== pctText) sv.textContent = pctText;
    }
  }
  function effectiveAccent() { return (state.accent || cfg.defaultAccent).toLowerCase(); }
  function syncInputs() {
    if (!open) return;
    var curAccent = state.accent || cfg.defaultAccent;
    var bgVal = state.bg || (eff ? eff.bg : "#ffffff");
    var textVal = state.text || (eff ? eff.ink : "#000000");
    function set(id, v) {
      var e = document.getElementById(id);
      if (e && e !== document.activeElement && e.value !== v) e.value = v;
    }
    set("kw-accent", toHex6(curAccent));
    set("kw-accent-hex", curAccent);
    set("kw-bg", toHex6(bgVal));
    set("kw-bg-hex", bgVal);
    set("kw-text", toHex6(textVal));
    set("kw-text-hex", textVal);
    var st = document.getElementById("kw-strength");
    if (st) {
      var pct = Math.round(effectiveStrength() * 100);
      if (st.value !== String(pct)) st.value = String(pct);
      st.disabled = !!state.bg;
    }
    var sv = document.getElementById("kw-strength-val");
    if (sv) sv.textContent = Math.round(effectiveStrength() * 100) + "%";
    [].forEach.call(document.querySelectorAll(".kw-swatch"), function (b) {
      b.classList.toggle("on", b.getAttribute("data-swatch").toLowerCase() === effectiveAccent());
    });
    [].forEach.call(document.querySelectorAll(".kw-base"), function (b) {
      b.classList.toggle("on", b.getAttribute("data-base") === state.base);
    });
  }

  function renderPalette() {
    readoutRefs = null;
    var el = ensurePop();
    var curAccent = state.accent || cfg.defaultAccent;
    var bgVal = state.bg || (eff ? eff.bg : "#ffffff");
    var textVal = state.text || (eff ? eff.ink : "#000000");
    var pct = Math.round(effectiveStrength() * 100);
    var sw = cfg.presets.map(function (p) {
      var on = p.toLowerCase() === effectiveAccent();
      return '<button class="kw-swatch' + (on ? " on" : "") + '" data-swatch="' + p +
        '" style="background:' + p + '" title="' + p + '"></button>';
    }).join("");

    el.innerHTML =
      '<div class="kw-mask" data-palette-close></div>' +
      '<div class="kw-panel" role="dialog" aria-label="主题配色">' +
        '<div class="kw-head"><b>主题配色</b>' +
          '<button class="kw-x" data-palette-close aria-label="关闭">×</button></div>' +
        '<div class="kw-body">' +
          '<div class="kw-label">主题色 · 整套页面的底色 / 卡片 / 文字 / 描边 / 选中框都由它派生</div>' +
          '<div class="kw-swatches">' + sw + "</div>" +
          '<div class="kw-row kw-slot">' +
            '<input type="color" id="kw-accent" value="' + toHex6(curAccent) + '">' +
            '<input type="text" id="kw-accent-hex" value="' + curAccent + '" spellcheck="false" maxlength="7">' +
            '<button class="kw-mini" data-apply="accent">应用</button>' +
            '<button class="kw-mini kw-clear" data-clear="accent" title="恢复默认主题色">↺</button>' +
          "</div>" +

          '<div class="kw-label">背景 · 默认按规则比例染色，也可单独指定</div>' +
          '<div class="kw-row kw-strength">' +
            '<span>染色强度</span>' +
            '<input type="range" id="kw-strength" min="0" max="100" value="' + pct + '"' +
              (state.bg ? " disabled" : "") + '>' +
            '<b id="kw-strength-val">' + pct + "%</b>" +
          "</div>" +
          '<div class="kw-row kw-slot">' +
            '<span class="kw-slotlabel">单独指定</span>' +
            '<input type="color" id="kw-bg" value="' + toHex6(bgVal) + '">' +
            '<input type="text" id="kw-bg-hex" value="' + bgVal + '" spellcheck="false" maxlength="7">' +
            '<button class="kw-mini" data-apply="bg">应用</button>' +
            '<button class="kw-mini kw-clear" data-clear="bg" title="恢复规则派生背景">↺</button>' +
          "</div>" +

          '<div class="kw-label">字体色 · 默认按规则派生，也可单独指定</div>' +
          '<div class="kw-row kw-slot">' +
            '<input type="color" id="kw-text" value="' + toHex6(textVal) + '">' +
            '<input type="text" id="kw-text-hex" value="' + textVal + '" spellcheck="false" maxlength="7">' +
            '<button class="kw-mini" data-apply="text">应用</button>' +
            '<button class="kw-mini kw-clear" data-clear="text" title="恢复规则派生文字色">↺</button>' +
          "</div>" +
          '<div class="kw-row"><button class="kw-mini" data-autofix>按最小对比度自动修正字体</button></div>' +

          '<div class="kw-contrast" id="kw-contrast">' +
            '<span>页面 <b data-ro="bg"></b></span>' +
            '<span>卡片 <b data-ro="surface"></b></span>' +
            '<span>文字 <b data-ro="ink"></b></span>' +
            '<span>主色 <b data-ro="accent"></b></span>' +
            '<span>强调字 <b data-ro="accentText"></b></span>' +
            '<span>选中填充 <b data-ro="selFill"></b></span>' +
            '<span>选中框 <b data-ro="selFrame"></b></span>' +
            '<span>水洗 <b data-ro="wash"></b></span>' +
            '<span class="kw-cratio">文字 / 卡片 <b data-ro="ratio"></b> ' +
              '<span data-ro="mark"></span></span>' +
          "</div>" +
          '<div class="kw-note">只用主题色时：页面 8%、卡片 16%、内层 20%、第三层 24%，' +
            "文字取主题色向反向基底混 80%；选中 / 悬停 / 描边用主题色半透明叠加，卡片叠白-alpha 高光与细边，" +
            "页面叠主题色氛围光与玻璃顶栏。深色下过暗的主题色会把高亮边缘自动提亮一档，保证选中框可见。" +
            "单独指定背景或字体色后，对应槽位改用你的颜色，细边、玻璃高光、选中框与背景水洗仍按当前底色与主题色派生。" +
            "红 / 黄 / 绿 对错色为功能色，始终不变。</div>" +
          '<div class="kw-actions">' +
            '<button class="kw-mini kw-base' + (state.base === "light" ? " on" : "") + '" data-base="light" title="浅色基底（保留主题色）">☀ 浅色</button>' +
            '<button class="kw-mini kw-base' + (state.base === "dark" ? " on" : "") + '" data-base="dark" title="深色基底（保留主题色）">☾ 深色</button>' +
            '<span class="kw-actions-spacer"></span>' +
            '<button class="kw-mini" data-clearall>清除自定义</button>' +
            '<button class="kw-mini primary" data-palette-close>完成</button>' +
          "</div>" +
        "</div>" +
      "</div>";
    updateReadout();
  }
  function openPalette() {
    open = true;
    document.documentElement.classList.add("theme-palette-open");
    renderPalette();
    ensurePop().classList.add("show");
  }
  function closePalette() {
    open = false;
    document.documentElement.classList.remove("theme-palette-open");
    if (pop) pop.classList.remove("show");
  }
  function togglePalette() { open ? closePalette() : openPalette(); }

  // ---------------------------------------------------------------- 事件
  function onDocClick(e) {
    var t = e.target;
    if (!t.closest) return;
    if (t.closest("[data-palette-toggle]")) { togglePalette(); return; }
    if (!open) return;
    var base = t.closest("[data-base]");
    if (base) { setBase(base.getAttribute("data-base")); return; }
    var sw = t.closest("[data-swatch]");
    if (sw) { setSlot("accent", sw.getAttribute("data-swatch")); return; }
    var apply = t.closest("[data-apply]");
    if (apply) {
      var name = apply.getAttribute("data-apply");
      var hi = document.getElementById("kw-" + name + "-hex");
      if (hi && isHex(hi.value)) setSlot(name, hi.value);
      return;
    }
    var clear = t.closest("[data-clear]");
    if (clear) { setSlot(clear.getAttribute("data-clear"), null); return; }
    if (t.closest("[data-autofix]")) { autoFixText(); return; }
    if (t.closest("[data-clearall]")) { clearAll(); return; }
    if (t.closest("[data-palette-close]")) { closePalette(); return; }
  }
  function onDocInput(e) {
    var id = e.target.id;
    if (id === "kw-accent" || id === "kw-bg" || id === "kw-text") {
      if (isHex(e.target.value)) setSlot(id.slice(3), e.target.value);
    } else if (id === "kw-strength") {
      setStrength(parseFloat(e.target.value) / 100);
    } else if (id === "kw-accent-hex" || id === "kw-bg-hex" || id === "kw-text-hex") {
      if (isHex(e.target.value)) setSlot(id.slice(3, -4), e.target.value);
    }
  }
  function bindEvents() {
    document.addEventListener("click", onDocClick);
    document.addEventListener("input", onDocInput, true);
    document.addEventListener("change", onDocInput, true);
    // 拖动中不写 localStorage，停下 / 收起控件 / 离开页面时补一次本地缓存
    document.addEventListener("change", function () { if (dirty) cacheLocal(); }, true);
    window.addEventListener("pagehide", function () { if (dirty) cacheLocal(); });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden && dirty) cacheLocal();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && open) closePalette();
    });
  }

  // ---------------------------------------------------------------- 启动
  load();
  cfg = mergeDefaults(null);
  applyBase();
  refresh();       // 立即按本地缓存应用，避免闪默认色
  loadConfig();    // 异步读取出厂默认色 / 预设色板
  loadRemote();    // 异步读取服务端用户配色（权威源）
  startPolling();  // 定时 / 切回页面时跟随其他端的改动

  if (window.MutationObserver) {
    new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) {
        if (ms[i].attributeName === "data-theme") {
          var t = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
          if (state.base !== t) {
            state.base = t;
            refresh();
          }
          break;
        }
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindEvents);
  } else {
    bindEvents();
  }

  window.KaoWoTheme = {
    refresh: refresh,
    openPalette: openPalette,
    setBase: setBase,
    setAccent: function (h) { setSlot("accent", h); },
    setBg: function (h) { setSlot("bg", h); },
    setText: function (h) { setSlot("text", h); },
    setStrength: setStrength,
    autoFixText: autoFixText,
    clearAll: clearAll,
    syncNow: pollOnce,
    getState: function () { return JSON.parse(JSON.stringify(state)); }
  };
})();