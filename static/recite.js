/* KaoWo 背题模式：默认遮答案、存疑选项 ?、不会做标记、筛选与模型解析展示。
 * 只读写 /api/recite/*，不创建考场、不写 data/sessions。 */
(function () {
  "use strict";

  var COMPACT_MQ = "(max-width: 900px), (min-aspect-ratio: 3/2) and (max-height: 620px)";
  var compactMql = window.matchMedia ? window.matchMedia(COMPACT_MQ) : null;
  function setDrawer(open) {
    document.documentElement.classList.toggle("drawer-open", !!open);
    var btn = document.getElementById("reciteSheetBtn");
    if (btn) {
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      var lbl = btn.querySelector(".db-label");
      if (lbl) lbl.textContent = open ? "收起" : "答题卡";
    }
    if (open) revealActiveCell(false);
  }
  function syncCompact() {
    var compact = compactMql ? compactMql.matches : false;
    var was = document.documentElement.classList.contains("compact");
    document.documentElement.classList.toggle("compact", compact);
    if (!compact) setDrawer(false);
    if (was !== compact && typeof S !== "undefined" && S && S.mode === "bank" && !S.loading) {
      if (compact) S.topOpen = false;
      render();
    }
  }
  syncCompact();
  if (compactMql) {
    if (compactMql.addEventListener) compactMql.addEventListener("change", syncCompact);
    else if (compactMql.addListener) compactMql.addListener(syncCompact);
  }

  var app = document.getElementById("app");
  var MATH_DELIMS = [
    { left: "$$", right: "$$", display: true },
    { left: "\\[", right: "\\]", display: true },
    { left: "$", right: "$", display: false },
    { left: "\\(", right: "\\)", display: false }
  ];

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function $(id) { return document.getElementById(id); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function isLetter(key) { return /^[A-Ha-h]$/.test(String(key || "")); }
  function renderMath(root) {
    if (!root || typeof renderMathInElement !== "function") return;
    try {
      renderMathInElement(root, {
        delimiters: MATH_DELIMS,
        throwOnError: false,
        errorColor: "#cc0000",
        ignoredTags: ["script", "noscript", "style", "textarea", "pre", "code", "option"],
        ignoredClasses: ["katex", "no-math"]
      });
    } catch (e) { /* 坏公式不影响阅读 */ }
  }
  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) throw new Error(data.error || (url + " → HTTP " + r.status));
        return data;
      });
    });
  }
  function postJSON(url, body) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) throw new Error(data.error || (url + " → HTTP " + r.status));
        return data;
      });
    });
  }
  function toast(msg) {
    var el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove("show"); }, 2200);
  }
  function defaultStats() {
    return { total: 0, viewed: 0, unknown: 0, marked_question: 0, marked_option: 0, doubt: 0, pending_explain: 0, explained: 0 };
  }

  var S = {
    mode: "", bankId: "", bank: null, stats: defaultStats(), items: [],
    view: [], pos: 0, filter: "all", order: "original", randRank: {},
    reveal: false, picked: [], topOpen: false, loading: false, error: "", reqSeq: 0, appliedSeq: 0, pointer: "",
    doubtOpen: false, doubtTouched: {}, doubtStatus: {}, doubtLs: {}, doubtTimer: 0, composing: false
  };
  var overviewRows = [];

  function isMarked(it) {
    var p = it.progress || {};
    return !!(p.unknown || (p.marks && p.marks.length));
  }
  function doubtTextOf(it) {
    var p = it && it.progress;
    return p && typeof p.doubt === "string" ? p.doubt : "";
  }
  function hasDoubt(it) {
    return !!doubtTextOf(it).trim();
  }
  function needsExplain(it) {
    return isMarked(it) || hasDoubt(it);
  }
  function findItemById(qid) {
    for (var i = 0; i < S.items.length; i++) {
      if (S.items[i].id === qid) return S.items[i];
    }
    return null;
  }
  function isFresh(it) {
    return !!(it.explanation && it.explanation.state === "fresh");
  }
  function isPending(it) {
    return needsExplain(it) && !isFresh(it);
  }
  function matchFilter(it) {
    var p = it.progress || {};
    var marks = p.marks || [];
    switch (S.filter) {
      case "unseen": return num(p.seen) === 0;
      case "unknown": return !!p.unknown;
      case "marked_opt": return marks.length > 0;
      case "marked": return !!(p.unknown || marks.length);
      case "pending": return isPending(it);
      case "done": return needsExplain(it) && isFresh(it);
      default: return true;
    }
  }
  function countFilter(key) {
    var n = 0;
    S.items.forEach(function (it) {
      var p = it.progress || {};
      var marks = p.marks || [];
      if (key === "all") n++;
      else if (key === "unseen" && num(p.seen) === 0) n++;
      else if (key === "unknown" && p.unknown) n++;
      else if (key === "marked_opt" && marks.length > 0) n++;
      else if (key === "marked" && (p.unknown || marks.length)) n++;
      else if (key === "pending" && isPending(it)) n++;
      else if (key === "done" && needsExplain(it) && isFresh(it)) n++;
    });
    return n;
  }
  function curItem() {
    if (!S.view.length) return null;
    var p = Math.max(0, Math.min(S.pos, S.view.length - 1));
    S.pos = p;
    return S.items[S.view[p]];
  }
  function ensureOrder() {
    if (S.order !== "random") return;
    S.items.forEach(function (it) {
      if (S.randRank[it.id] == null) S.randRank[it.id] = Math.random();
    });
  }
  function pickedText(it) {
    var arr = S.picked || [];
    var keys = ((it && it.options) || []).map(function (o) { return o.key; })
      .filter(function (k) { return arr.indexOf(k) >= 0; });
    return keys.join("、");
  }
  function isPickedCorrect(it) {
    var picked = (S.picked || []).slice().sort();
    var answer = ((it && it.answer) || []).map(String).sort();
    if (picked.length !== answer.length) return false;
    for (var i = 0; i < picked.length; i++) {
      if (picked[i] !== answer[i]) return false;
    }
    return true;
  }
  function rebuildView(keepQid) {
    ensureOrder();
    var arr = [];
    S.items.forEach(function (it, i) { if (matchFilter(it)) arr.push(i); });
    if (S.order === "random") {
      arr.sort(function (a, b) { return (S.randRank[S.items[a].id] || 0) - (S.randRank[S.items[b].id] || 0); });
    }
    S.view = arr;
    if (!arr.length) { S.pos = 0; return; }
    if (keepQid) {
      var p = 0;
      for (var i = 0; i < arr.length; i++) {
        if (S.items[arr[i]].id === keepQid) { p = i; break; }
      }
      S.pos = p;
    } else {
      S.pos = Math.min(S.pos, arr.length - 1);
    }
  }

  // 进度指针与「看过」语义：是否显示答案即是否看过；落在看过的题上直接显示答案。
  function isViewed(it) {
    return !!(it && it.progress && num(it.progress.seen) > 0);
  }
  function applySeenReveal(it) {
    S.picked = [];
    S.reveal = isViewed(it);
  }
  function savePointer(qid) {
    if (!S.bankId || !qid || S.pointer === qid) return;
    S.pointer = qid;
    postJSON("/api/recite/bank/" + encodeURIComponent(S.bankId) + "/progress", { current: qid }).catch(function () {});
  }

  // ------------------------------------------------------------ 载入

  function loadOverview() {
    S.mode = "overview";
    S.loading = true;
    S.error = "";
    document.documentElement.classList.remove("recite-bank");
    app.classList.remove("has-sheet");
    setDrawer(false);
    app.innerHTML = '<div class="loading">正在载入背题总览…</div>';
    getJSON("/api/recite/overview").then(function (data) {
      S.loading = false;
      overviewRows = data.banks || [];
      render();
    }).catch(function (e) {
      S.loading = false;
      S.error = String(e && e.message || e);
      render();
    });
  }

  function loadBank(bankId, opts) {
    opts = opts || {};
    S.mode = "bank";
    document.documentElement.classList.add("recite-bank");
    app.classList.add("has-sheet");
    var initial = !S.bankId || opts.initial;
    if (initial) {
      S.bankId = bankId;
      S.filter = "all";
      S.order = "original";
      S.randRank = {};
      S.pos = 0;
      S.reveal = false;
      S.picked = [];
      S.topOpen = false;
      S.pointer = "";
      S.doubtOpen = false;
      S.doubtTouched = {};
      S.doubtStatus = {};
      S.doubtLs = {};
    } else if (S.bankId && S.bankId !== bankId) {
      S.doubtLs = {};
      S.doubtTouched = {};
    }
    var localUnsaved = {};
    Object.keys(S.doubtTouched).forEach(function (qid) {
      var lit = findItemById(qid);
      if (lit) localUnsaved[qid] = doubtTextOf(lit);
    });
    var oldId = curItem() ? curItem().id : "";
    var oldReveal = S.reveal;
    var oldPicked = (S.picked || []).slice();
    if (initial) {
      S.loading = true;
      S.items = [];
      app.innerHTML = '<div class="loading">正在载入背题题库…</div>';
    }
    getJSON("/api/recite/bank/" + encodeURIComponent(bankId)).then(function (data) {
      S.loading = false;
      S.error = "";
      S.bankId = bankId;
      S.bank = data.bank || { id: bankId, title: bankId };
      S.stats = data.stats || defaultStats();
      S.items = data.items || [];
      Object.keys(localUnsaved).forEach(function (qid) {
        var it = findItemById(qid);
        if (it) {
          it.progress.doubt = localUnsaved[qid];
          S.doubtStatus[qid] = "saving";
        }
      });
      var restoredLs = mergeLsDoubts(bankId);
      var savedPointer = initial ? String(data.current || "") : "";
      var keepId = opts.keep ? oldId : savedPointer;
      rebuildView(keepId);
      if (opts.keep && opts.keepReveal && keepId && curItem() && curItem().id === keepId) {
        S.reveal = oldReveal;
        S.picked = oldPicked;
      } else {
        applySeenReveal(curItem());
      }
      if (initial) S.pointer = savedPointer;
      if (document.querySelector(".doubt-input:focus")) {
        var fcur = curItem();
        if (fcur) refreshDoubtDom(fcur.id);
      } else {
        render();
      }
      if (initial && curItem()) savePointer(curItem().id);
      if (Object.keys(S.doubtTouched).length) {
        if (restoredLs) scheduleDoubtSave(400);
        else saveDoubtsNow(false);
      }
    }).catch(function (e) {
      S.loading = false;
      S.error = String(e && e.message || e);
      if (!S.items.length) {
        document.documentElement.classList.remove("recite-bank");
        app.classList.remove("has-sheet");
        setDrawer(false);
      }
      render();
    });
  }

  // ------------------------------------------------------------ 渲染

  function render() {
    if (S.mode === "overview") return renderOverview();
    if (S.loading && !S.items.length) {
      app.innerHTML = '<div class="loading">正在载入背题题库…</div>';
      return;
    }
    if (S.error && !S.items.length) {
      app.innerHTML = '<section class="card"><div class="err-tip">加载失败：' + esc(S.error) + '</div>' +
        '<div style="padding:16px 18px"><button class="btn" id="retryBtn">重试</button> <a class="btn" href="/">去题库总览</a> <a class="btn" href="/recite">返回总览</a></div></section>';
      return;
    }
    renderBank();
  }

  function renderOverview() {
    if (S.loading) {
      app.innerHTML = '<div class="loading">正在载入背题总览…</div>';
      return;
    }
    var html = '<section class="card"><div class="card-head"><h2>背题模式</h2>' +
      '<span class="sub">默认遮答案 · 点选项实时判对错 · 标记收藏 / 不会做 / 存疑选项 · 背完让助手统一解析</span>' +
      '<span class="spacer"></span><a class="btn sm" href="/">题库总览</a><button class="btn sm" id="refreshBtn">刷新</button></div>';
    if (S.error) {
      html += '<div class="err-tip">加载失败：' + esc(S.error) + '</div>';
    }
    if (!overviewRows.length) {
      html += '<div class="empty-tip">还没有启动过背题的题库。到 <a href="/">题库总览</a> 点「启动背题」后才会出现在这里。</div>';
    } else {
      html += '<div class="rv-list">';
      overviewRows.forEach(function (b) {
        var st = b.stats || {};
        html += '<a class="rv-row" href="/recite?bank=' + encodeURIComponent(b.id) + '">' +
          '<div class="rv-title"><div class="t1">' + esc(b.title || b.id) + '</div><div class="t2">' + esc(b.id) + '</div></div>' +
          '<div class="rv-stats">' +
            '<span>共 <b>' + num(b.count) + '</b> 题</span>' +
            '<span>已看 <b>' + num(st.viewed) + '</b></span>' +
            '<span>不会 <b>' + num(st.unknown) + '</b></span>' +
            '<span>存疑 <b>' + num(st.marked_option) + '</b></span>' +
            '<span class="' + (num(st.pending_explain) ? "warn" : "") + '">待解析 <b>' + num(st.pending_explain) + '</b></span>' +
            '<span>已解析 <b>' + num(st.explained) + '</b></span>' +
          '</div>' +
          '<div class="rv-act">进入 →</div>' +
        '</a>';
      });
      html += '</div>';
    }
    html += '</section>';
    app.innerHTML = html;
  }

  function statusBadges(it) {
    var p = it.progress || {};
    var marks = p.marks || [];
    var out = "";
    if (p.unknown) out += '<span class="rbadge amber">不会做</span>';
    if (marks.length) out += '<span class="rbadge amber">存疑 ' + esc(marks.join("、")) + '</span>';
    if (needsExplain(it)) {
      out += isFresh(it)
        ? '<span class="rbadge green">已解析</span>'
        : '<span class="rbadge muted">待解析</span>';
    }
    return out;
  }

  function originalExplainHtml(it) {
    var text = String(it.bank_explanation || "").trim();
    return '<div class="explain orig">' +
      '<div class="exp-head"><b>原解析</b></div>' +
      '<div class="exp-body' + (text ? "" : " empty") + '">' + esc(text || "暂无原解析。") + '</div>' +
    '</div>';
  }

  function aiExplainHtml(it) {
    var exp = it.explanation;
    var text = exp ? String(exp.text || "").trim() : "";
    var stale = !!(exp && exp.state !== "fresh");
    return '<div class="explain ai' + (stale ? " stale" : "") + '">' +
      '<div class="exp-head"><b>AI 解析</b>' +
        (stale ? '<span class="rbadge amber">标记已更新，待重新解析</span>' : '') +
      '</div>' +
      '<div class="exp-body' + (text ? "" : " empty") + '">' + esc(text || "暂无 AI 解析。") + '</div>' +
    '</div>';
  }

  function sheetCellMeta(it) {
    var p = it.progress || {};
    var marks = p.marks || [];
    var tips = [];
    if (p.favorite) tips.push("收藏");
    if (p.unknown) tips.push("不会做");
    if (marks.length) tips.push("存疑选项 " + marks.join("、"));
    if (hasDoubt(it)) tips.push("有疑问");
    if (!num(p.seen)) tips.push("未看");
    return {
      tip: "第 " + num(it.no) + " 题" + (tips.length ? "：" + tips.join("、") : "")
    };
  }

  function renderSheetHtml() {
    var total = S.items.length;
    var viewed = 0, fav = 0;
    var cur = curItem();
    var cells = S.items.map(function (it, i) {
      var p = it.progress || {};
      var seen = num(p.seen) > 0;
      var marks = p.marks || [];
      var cls = ["cell"];
      if (seen) viewed++;
      if (p.unknown) cls.push("unknown");
      else if (seen) cls.push("done");
      if (marks.length) cls.push("mark");
      if (hasDoubt(it)) cls.push("has-doubt");
      if (p.favorite) { cls.push("fav"); fav++; }
      if (cur && it.id === cur.id) cls.push("current");
      var tip = sheetCellMeta(it).tip;
      return '<button class="' + cls.join(" ") + '" data-jump="' + esc(it.id) + '" data-i="' + i +
        '" title="' + esc(tip) + '" aria-label="' + esc(tip) + '">' + num(it.no) + '</button>';
    }).join("");
    var title = S.bank ? (S.bank.title || S.bank.id) : S.bankId;
    return '<aside class="sheet answer-sheet recite-sheet">' +
      '<div class="drawer-head"><div class="drawer-title">' + esc(title) + '</div>' +
        '<div class="drawer-tools"><button class="drawer-close" data-drawer-close>收起</button></div></div>' +
      '<div class="sheet-head">' +
        '<span class="sheet-title">答题卡</span>' +
        '<span id="sheetCount">已看 ' + viewed + ' / ' + total + (fav ? ' · ✦ ' + fav : '') + '</span>' +
      '</div>' +
      '<div class="grid" id="grid">' + cells + '</div>' +
      '<div class="legend">' +
        '<span><i class="lg-done"></i>已看</span>' +
        '<span><i class="lg-todo"></i>未看</span>' +
        '<span><i class="lg-fav">✦</i>收藏</span>' +
        '<span><i class="lg-mark"></i>存疑选项</span>' +
        '<span><i class="lg-doubt"></i>有疑问</span>' +
        '<span><i class="lg-unknown"></i>不会做</span>' +
      '</div>' +
    '</aside>';
  }

  var cellRevealRaf = 0;
  function ensureActiveCellVisible(smooth) {
    var grid = document.getElementById("grid");
    if (!grid) return;
    var cell = grid.querySelector(".cell.current");
    if (!cell) return;
    var compact = document.documentElement.classList.contains("compact");
    var box = compact ? (grid.closest(".answer-sheet") || grid) : grid;
    var br = box.getBoundingClientRect();
    var cr = cell.getBoundingClientRect();
    if (cr.top >= br.top - 1 && cr.bottom <= br.bottom + 1) return;
    var max = Math.max(0, box.scrollHeight - box.clientHeight);
    var target = box.scrollTop + (cr.top - br.top) - (box.clientHeight - cr.height) / 2;
    target = Math.max(0, Math.min(max, target));
    if (Math.abs(target - box.scrollTop) < 1) return;
    if (box.scrollTo) box.scrollTo({ top: target, behavior: smooth ? "smooth" : "auto" });
    else box.scrollTop = target;
  }
  function revealActiveCell(smooth) {
    if (cellRevealRaf && window.cancelAnimationFrame) window.cancelAnimationFrame(cellRevealRaf);
    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
    cellRevealRaf = raf(function () {
      cellRevealRaf = 0;
      ensureActiveCellVisible(smooth);
    });
  }

  function applyHtml(html) {
    var oldGrid = document.getElementById("grid");
    var oldGridScroll = oldGrid ? oldGrid.scrollTop : 0;
    var oldAside = document.querySelector(".recite-layout .answer-sheet");
    var oldAsideScroll = oldAside ? oldAside.scrollTop : 0;
    app.innerHTML = html;
    var ngrid = document.getElementById("grid");
    var naside = document.querySelector(".recite-layout .answer-sheet");
    if (ngrid && oldGridScroll) ngrid.scrollTop = oldGridScroll;
    if (naside && oldAsideScroll) naside.scrollTop = oldAsideScroll;
    renderMath(app);
    if (S.mode === "bank") revealActiveCell(true);
  }

  function scrollToBankTop() {
    if (document.documentElement.classList.contains("compact")) {
      var top = document.querySelector(".recite-top");
      if (top) {
        var y = Math.max(0, top.getBoundingClientRect().top + window.scrollY - 64);
        try { window.scrollTo({ top: y, behavior: "smooth" }); } catch (e) { window.scrollTo(0, y); }
        return;
      }
    }
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) { window.scrollTo(0, 0); }
  }

  function jumpToQuestion(qid) {
    var target = -1;
    for (var i = 0; i < S.items.length; i++) {
      if (S.items[i].id === qid) { target = i; break; }
    }
    if (target < 0) return;
    var cur = curItem();
    setDrawer(false);
    if (cur && cur.id === qid) return;
    saveDoubtsNow(false);
    S.doubtOpen = false;
    var vp = S.view.indexOf(target);
    if (vp < 0) {
      S.filter = "all";
      rebuildView(qid);
    } else {
      S.pos = vp;
    }
    applySeenReveal(S.items[target]);
    if (document.documentElement.classList.contains("compact")) S.topOpen = false;
    render();
    scrollToBankTop();
    savePointer(qid);
  }

  function renderBank() {
    var st = S.stats || defaultStats();
    var title = S.bank ? (S.bank.title || S.bank.id) : S.bankId;
    var filters = [
      ["all", "全部"], ["unseen", "未看"], ["unknown", "不会做"],
      ["marked_opt", "存疑选项"], ["marked", "有标记"], ["pending", "待解析"], ["done", "已解析"]
    ];
    var chips = filters.map(function (f) {
      return '<button class="chip' + (S.filter === f[0] ? " on" : "") + '" data-filter="' + f[0] + '">' +
        f[1] + '<span class="n">' + countFilter(f[0]) + '</span></button>';
    }).join("");

    var compactNow = document.documentElement.classList.contains("compact");
    var topCollapsed = compactNow && !S.topOpen;
    var html = '<div class="recite-layout"><div class="recite-main-col"><div class="recite-top' + (topCollapsed ? " is-collapsed" : "") + '">' +
      '<div class="recite-top-summary">' +
        '<div class="ts-main"><div class="ts-title">' + esc(title) + '</div>' +
          '<div class="ts-sub" id="tsSub">已看 ' + num(st.viewed) + ' / ' + num(st.total) + ' · 待解析 ' + num(st.pending_explain) + '</div></div>' +
        '<button class="btn sm" id="topToggleBtn" type="button" aria-expanded="' + (S.topOpen ? "true" : "false") + '">' +
          (S.topOpen ? "收起" : "展开") + '</button>' +
      '</div>' +
      '<div class="recite-top-body">' +
      '<div class="recite-title-row"><div><h1>' + esc(title) + '</h1>' +
      '<div class="sub">共 ' + num(st.total) + ' 题 · 背题进度只保存在本机，不生成考场记录</div></div>' +
      '<div class="recite-top-actions">' +
        '<a class="btn sm" href="/recite">全部题库</a>' +
        '<button class="btn sm" id="refreshBtn">刷新解析</button>' +
        '<button class="btn sm ghost" id="resetBtn">重置进度</button>' +
      '</div></div>' +
      '<div class="recite-stats">' +
        '<span class="rstat">已看 <b>' + num(st.viewed) + '</b> / ' + num(st.total) + '</span>' +
        '<span class="rstat">不会做 <b>' + num(st.unknown) + '</b></span>' +
        '<span class="rstat">存疑选项 <b>' + num(st.marked_option) + '</b></span>' +
        '<span class="rstat' + (num(st.pending_explain) ? " amber" : "") + '">待解析 <b>' + num(st.pending_explain) + '</b></span>' +
        '<span class="rstat' + (num(st.explained) ? " green" : "") + '">已解析 <b>' + num(st.explained) + '</b></span>' +
      '</div>';
    html += '<div class="filterbar"><div class="chips">' + chips + '</div>' +
      '<button class="btn sm" id="orderBtn">顺序：' + (S.order === "random" ? "随机" : "原序") + '</button></div></div></div>';

    var it = curItem();
    if (!it) {
      html += '<div class="recite-card"><div class="empty-filter">当前筛选下没有题目<br>' +
        '<button class="btn" id="clearFilter">显示全部</button></div></div></div>' +
        renderSheetHtml() + '</div><div class="drawer-mask" data-drawer-close></div>';
      applyHtml(html);
      return;
    }

    var p = it.progress || {};
    var marks = p.marks || [];
    var multi = it.type === "multiple";
    var answerKeys = (it.answer || []).map(String);
    var pickedKeys = S.picked || [];
    var pickedOk = S.picked.length > 0 && isPickedCorrect(it);
    // 多选题只有勾过选项再揭晓才算作答判定；未勾选直接点「显示答案」只展示正确答案，不判漏选
    var judged = S.reveal && pickedKeys.length > 0;
    var body = "";
    if (it.options && it.options.length) {
      body = '<div class="options">' + it.options.map(function (o) {
        var mk = marks.indexOf(o.key) >= 0;
        var right = answerKeys.indexOf(o.key) >= 0;
        var mine = pickedKeys.indexOf(o.key) >= 0;
        var wrongPick = judged && mine && !right;
        var missed = judged && multi && right && !mine;
        var tone = "";
        if (S.reveal) {
          if (wrongPick || missed) tone = " o-red";
          else if (right) tone = " o-green";
        } else if (mine) {
          tone = " selected";
        }
        var tags = [];
        if (S.reveal) {
          if (right) tags.push('<span class="ans-tick right">正确答案</span>');
          if (mine) tags.push('<span class="ans-tick ' + (right ? "mine-ok" : "mine-bad") + '">' +
            '你的选择' + (wrongPick ? "·错选" : "") + '</span>');
          if (missed) tags.push('<span class="ans-tick missed">漏选</span>');
        }
        return '<div class="opt' + tone + (mk ? " has-mark" : "") + '" data-opt="' + esc(o.key) + '">' +
          '<span class="dot' + (multi ? " square" : "") + '"></span>' +
          (isLetter(o.key) ? '<span class="key">' + esc(o.key) + '</span>' : '') +
          '<span class="txt">' + esc(o.text) + '</span>' +
          (tags.length ? '<span class="opt-tags">' + tags.join("") + '</span>' : '') +
          '<button class="markbtn' + (mk ? " on" : "") + '" data-mark="' + esc(o.key) +
            '" title="标记这个选项存疑" aria-pressed="' + (mk ? "true" : "false") + '">?</button>' +
        '</div>';
      }).join("") + '</div>';
    }

    var answerZone = '<div class="answer-zone">';
    if (!S.reveal) {
      var revealLabel = (multi && S.picked.length) ? "确认答案" : "显示答案";
      answerZone += '<div class="answer-lock">' +
        '<button class="btn primary reveal-btn" data-reveal>' + revealLabel + '</button>' +
      '</div>';
    } else {
      var isText = it.type === "fill" || it.type === "short";
      var userPart = "";
      if (S.picked.length && it.options && it.options.length) {
        userPart = '<span class="lbl">你的答案</span>' +
          '<b class="val mine ' + (pickedOk ? "ok" : "bad") + '">' + esc(pickedText(it)) + '</b>';
      }
      answerZone += '<div class="answer-box">' +
        '<div class="answer-line">' + userPart +
          '<span class="lbl">' + (isText ? "参考答案" : "正确答案") + '</span>' +
          '<b class="val">' + esc(it.answer_text) + '</b>' +
        '</div>' +
      '</div>' + originalExplainHtml(it) + aiExplainHtml(it);
    }
    answerZone += '</div>';

    var dOpen = !!S.doubtOpen;
    var doubtBtn = '<button class="doubt-btn' + (hasDoubt(it) ? " has" : "") + '" id="doubtBtn" type="button" ' +
      'data-doubt="' + esc(it.id) + '" aria-expanded="' + (dOpen ? "true" : "false") + '" ' +
      'title="' + (hasDoubt(it) ? "已有疑问" : "记录对这道题的疑问") + '">疑问</button>';
    var foot = '<div class="recite-foot">' +
      '<div class="nav-group">' +
        '<button class="btn" id="prevBtn"' + (S.pos <= 0 ? " disabled" : "") + '>上一题</button>' +
        '<button class="btn" id="nextBtn"' + (S.pos >= S.view.length - 1 ? " disabled" : "") + '>下一题</button>' +
      '</div>' +
      '<div class="reveal-slot">' +
        (S.reveal ? '<button class="btn reveal-btn on" data-reveal>遮住答案</button>' : '') +
      '</div>' +
      '<div class="foot-actions">' +
        '<button class="fav-btn' + (p.favorite ? " on" : "") + '" id="favBtn" title="收藏本题，仅用于标出题目" aria-label="收藏" aria-pressed="' + (p.favorite ? "true" : "false") + '">' +
          '<span class="fav-star">' + (p.favorite ? "★" : "☆") + '</span></button>' +
        doubtBtn +
        '<button class="unknown-btn' + (p.unknown ? " on" : "") + '" id="unknownBtn" title="标记整题不会做">' +
          '不会做' + (p.unknown ? " ✓" : "") + '</button>' +
      '</div>' +
    '</div>';
    var doubtBox = dOpen
      ? '<div class="doubt-box" id="doubtBox">' +
          '<textarea class="doubt-input" id="doubtInput" data-doubt-input="' + esc(it.id) + '" maxlength="2000" ' +
            'aria-label="对本题的疑问" placeholder="这题哪里不明白？例如：C 和 D 的区别 / 为什么不是 B">' +
            esc(doubtTextOf(it)) + '</textarea>' +
          '<div class="doubt-status" id="doubtStatus" data-doubt-status="' + esc(it.id) + '">' +
            esc(doubtStatusLabel(it)) + '</div>' +
        '</div>'
      : "";

    html += '<article class="recite-card' + (S.reveal ? " is-revealed" : "") + '">' +
      '<div class="qhead">' +
        '<span class="no">第 ' + num(it.no) + ' 题</span><span class="sep">/</span>' +
        '<span>' + esc(it.type_label) + '</span><span class="sep">·</span><span>' + esc(it.score) + ' 分</span>' +
        '<span id="qBadges" style="display:contents">' + statusBadges(it) + '</span>' +
        '<span class="score">' + (S.pos + 1) + ' / ' + S.view.length + '</span>' +
      '</div>' +
      '<div class="stem">' + esc(it.stem) + '</div>' +
      body + answerZone + foot + doubtBox +
    '</article></div>' + renderSheetHtml() +
    '</div><div class="drawer-mask" data-drawer-close></div>';

    applyHtml(html);
  }

  // ------------------------------------------------------------ 操作

  function postProgress(qid, payload) {
    payload = payload || {};
    payload.qid = qid;
    S.reqSeq += 1;
    var seq = S.reqSeq;
    return postJSON("/api/recite/bank/" + encodeURIComponent(S.bankId) + "/progress", payload)
      .then(function (resp) {
        if (seq < S.appliedSeq) return resp;
        S.appliedSeq = seq;
        if (resp && resp.stats) S.stats = resp.stats;
        if (resp && resp.item) {
          for (var i = 0; i < S.items.length; i++) {
            if (S.items[i].id === resp.item.id) {
              if (S.doubtTouched[resp.item.id] || isDoubtFocused(resp.item.id)) {
                resp.item.progress.doubt = doubtTextOf(S.items[i]);
              }
              S.items[i] = resp.item;
              break;
            }
          }
        }
        var focusId = curItem() ? curItem().id : "";
        var wasCurrent = focusId === qid;
        rebuildView(focusId || qid);
        var landed = curItem();
        if (wasCurrent && (!landed || landed.id !== qid)) {
          applySeenReveal(landed);
          if (landed) savePointer(landed.id);
        }
        if (isDoubtFocused(qid)) refreshDoubtDom(qid);
        else render();
        return resp;
      })
      .catch(function (e) {
        toast("保存失败：" + (e && e.message || e));
        loadBank(S.bankId, { keep: true, keepReveal: S.reveal });
      });
  }

  // ------------------------------------------------------------ 疑问板（与做题页同一规则：每题一条字符串）

  function lsKey(bankId) { return "recite-doubts:" + (bankId || S.bankId); }
  function readLsMap(bankId) {
    try {
      var d = JSON.parse(localStorage.getItem(lsKey(bankId)) || "{}");
      return d && typeof d === "object" ? d : {};
    } catch (e) { return {}; }
  }
  function writeLsMap(map, bankId) {
    try {
      var clean = {};
      Object.keys(map || {}).forEach(function (k) {
        if (String(map[k] || "").trim()) clean[k] = String(map[k]);
      });
      if (Object.keys(clean).length) localStorage.setItem(lsKey(bankId), JSON.stringify(clean));
      else localStorage.removeItem(lsKey(bankId));
    } catch (e) {}
  }
  function saveLsDoubts() { writeLsMap(S.doubtLs, S.bankId); }

  function mergeLsDoubts(bankId) {
    var raw = readLsMap(bankId);
    var restored = false;
    Object.keys(raw).forEach(function (qid) {
      var it = findItemById(qid);
      if (!it || !it.progress) return;
      var localText = String(raw[qid] || "").slice(0, 2000);
      if (!localText.trim()) return;
      if (localText.trim() === doubtTextOf(it).trim()) return;
      S.doubtLs[qid] = localText;
      S.doubtTouched[qid] = true;
      S.doubtStatus[qid] = "saving";
      it.progress.doubt = localText;
      restored = true;
    });
    writeLsMap(S.doubtLs, bankId);
    return restored;
  }

  function doubtStatusLabel(it) {
    var qid = it.id;
    var s = S.doubtStatus[qid];
    if (s === "saving") return "正在保存…";
    if (s === "error") return "保存失败，已存本地";
    if (s === "saved" || hasDoubt(it)) return "已自动保存";
    return "输入后自动保存";
  }

  function isDoubtFocused(qid) {
    var el = document.activeElement;
    return !!(el && el.classList && el.classList.contains("doubt-input") &&
      el.getAttribute("data-doubt-input") === qid);
  }

  function refreshDoubtDom(qid) {
    var it = findItemById(qid);
    if (!it) return;
    var has = hasDoubt(it);
    [].forEach.call(document.querySelectorAll(".doubt-btn"), function (btn) {
      if (btn.getAttribute("data-doubt") !== qid) return;
      btn.classList.toggle("has", has);
      btn.setAttribute("aria-expanded", S.doubtOpen ? "true" : "false");
      btn.title = has ? "已有疑问" : "记录对这道题的疑问";
    });
    [].forEach.call(document.querySelectorAll(".doubt-status"), function (el) {
      if (el.getAttribute("data-doubt-status") === qid) el.textContent = doubtStatusLabel(it);
    });
    [].forEach.call(document.querySelectorAll("#grid .cell"), function (cell) {
      if (cell.getAttribute("data-jump") !== qid) return;
      cell.classList.toggle("has-doubt", has);
      var tip = sheetCellMeta(it).tip;
      cell.title = tip;
      cell.setAttribute("aria-label", tip);
    });
    var cur = curItem();
    if (cur && cur.id === qid) {
      var qb = document.getElementById("qBadges");
      if (qb) qb.innerHTML = statusBadges(it);
      var aiHead = document.querySelector(".explain.ai .exp-head");
      if (aiHead) {
        var stale = !!(it.explanation && it.explanation.state !== "fresh");
        aiHead.innerHTML = "<b>AI 解析</b>" + (stale ? '<span class="rbadge amber">标记已更新，待重新解析</span>' : "");
      }
    }
    [].forEach.call(document.querySelectorAll(".chip[data-filter] .n"), function (nEl) {
      var chip = nEl.parentNode;
      var f = chip && chip.getAttribute("data-filter");
      if (f) nEl.textContent = countFilter(f);
    });
    var tsSub = document.getElementById("tsSub");
    if (tsSub) tsSub.textContent = "已看 " + num(S.stats.viewed) + " / " + num(S.stats.total) + " · 待解析 " + num(S.stats.pending_explain);
  }

  function scheduleDoubtSave(ms) {
    clearTimeout(S.doubtTimer);
    S.doubtTimer = setTimeout(function () {
      S.doubtTimer = 0;
      saveDoubtsNow(false);
    }, ms || 500);
  }

  function saveDoubtsNow(opts) {
    opts = opts || {};
    clearTimeout(S.doubtTimer);
    S.doubtTimer = 0;
    if (S.mode !== "bank" || !S.bankId) return Promise.resolve(null);
    var qids = Object.keys(S.doubtTouched).filter(function (qid) { return !!findItemById(qid); });
    if (!qids.length) { saveLsDoubts(); return Promise.resolve(null); }
    var bankId = S.bankId;
    var doubts = {};
    qids.forEach(function (qid) {
      doubts[qid] = doubtTextOf(findItemById(qid));
      delete S.doubtTouched[qid];
    });
    saveLsDoubts();
    var url = "/api/recite/bank/" + encodeURIComponent(bankId) + "/progress";
    var payload = { doubts: doubts, doubts_touched: qids };
    if (opts.beacon) {
      var raw = JSON.stringify(payload);
      var sent = false;
      try {
        if (navigator.sendBeacon) sent = navigator.sendBeacon(url, new Blob([raw], { type: "application/json" }));
      } catch (e) {}
      if (!sent) {
        try { fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: raw, keepalive: true }); } catch (e2) {}
      }
      return Promise.resolve(null);
    }
    return postJSON(url, payload).then(function (resp) {
      if (S.bankId !== bankId) return resp;
      if (resp && resp.stats) S.stats = resp.stats;
      qids.forEach(function (qid) {
        if (S.doubtTouched[qid]) return;
        var it = findItemById(qid);
        var upd = resp && resp.updated && resp.updated[qid];
        if (!it) return;
        if (upd) {
          it.explanation = upd.explanation;
          if (it.progress && upd.progress) {
            it.progress.updated_at = upd.progress.updated_at;
            if (!isDoubtFocused(qid)) it.progress.doubt = upd.progress.doubt;
          }
        }
        S.doubtStatus[qid] = "saved";
        delete S.doubtLs[qid];
        refreshDoubtDom(qid);
      });
      saveLsDoubts();
      return resp;
    }).catch(function () {
      if (S.bankId !== bankId) return null;
      qids.forEach(function (qid) {
        S.doubtTouched[qid] = true;
        S.doubtStatus[qid] = "error";
        var it = findItemById(qid);
        if (it) S.doubtLs[qid] = doubtTextOf(it);
        refreshDoubtDom(qid);
      });
      saveLsDoubts();
      return null;
    });
  }

  function flushDoubtsBeacon() {
    if (S.mode !== "bank" || !S.bankId) return;
    clearTimeout(S.doubtTimer);
    S.doubtTimer = 0;
    var qids = Object.keys(S.doubtTouched).filter(function (qid) { return !!findItemById(qid); });
    Object.keys(S.doubtLs).forEach(function (qid) {
      if (qids.indexOf(qid) < 0 && findItemById(qid)) qids.push(qid);
    });
    if (!qids.length) return;
    var doubts = {};
    qids.forEach(function (qid) {
      doubts[qid] = doubtTextOf(findItemById(qid));
      delete S.doubtTouched[qid];
    });
    saveLsDoubts();
    var url = "/api/recite/bank/" + encodeURIComponent(S.bankId) + "/progress";
    var raw = JSON.stringify({ doubts: doubts, doubts_touched: qids });
    var sent = false;
    try {
      if (navigator.sendBeacon) sent = navigator.sendBeacon(url, new Blob([raw], { type: "application/json" }));
    } catch (e) {}
    if (!sent) {
      try { fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: raw, keepalive: true }); } catch (e2) {}
    }
  }

  function onDoubtInput(qid, value, deferSave) {
    var it = findItemById(qid);
    if (!it || !it.progress) return;
    it.progress.doubt = String(value == null ? "" : value).slice(0, 2000);
    S.doubtTouched[qid] = true;
    S.doubtLs[qid] = it.progress.doubt;
    S.doubtStatus[qid] = "saving";
    saveLsDoubts();
    refreshDoubtDom(qid);
    if (!deferSave) scheduleDoubtSave(500);
  }

  function focusDoubtInput(qid) {
    var el = document.getElementById("doubtInput");
    if (!el || el.getAttribute("data-doubt-input") !== qid) return;
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    setTimeout(function () {
      try { el.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (e) { el.scrollIntoView(false); }
    }, 80);
  }

  function toggleDoubt(qid) {
    if (!qid) return;
    var opening = !S.doubtOpen;
    saveDoubtsNow(false);
    S.doubtOpen = opening;
    var y = window.scrollY || document.documentElement.scrollTop || 0;
    render();
    try { window.scrollTo(0, y); } catch (e) { window.scrollTo(0, y); }
    if (opening) setTimeout(function () { focusDoubtInput(qid); }, 30);
    else {
      var b = document.getElementById("doubtBtn");
      if (b) {
        try { b.focus({ preventScroll: true }); } catch (e) { b.focus(); }
      }
    }
  }

  function toggleMark(key) {
    var it = curItem();
    if (!it) return;
    var marks = (it.progress.marks || []).slice();
    var idx = marks.indexOf(key);
    if (idx >= 0) marks.splice(idx, 1);
    else marks.push(key);
    marks.sort();
    it.progress.marks = marks;
    render();
    postProgress(it.id, { marks: marks });
  }

  function toggleUnknown() {
    var it = curItem();
    if (!it) return;
    it.progress.unknown = !it.progress.unknown;
    render();
    postProgress(it.id, { unknown: it.progress.unknown });
  }

  function toggleFavorite() {
    var it = curItem();
    if (!it) return;
    it.progress.favorite = !it.progress.favorite;
    render();
    postProgress(it.id, { favorite: it.progress.favorite });
  }

  // 是否显示答案即该题是否看过：显示记看过，遮住或切走时未显示记未看。
  function markSeen(it, viewed) {
    if (!it || !it.progress) return;
    var v = viewed ? 1 : 0;
    if (num(it.progress.seen) === v) return;
    it.progress.seen = v;
    postProgress(it.id, { seen: v });
  }

  function toggleReveal() {
    var it = curItem();
    if (!it) return;
    S.reveal = !S.reveal;
    if (!S.reveal) S.picked = [];
    render();
    markSeen(it, S.reveal);
  }

  function hideRevealedAnswer() {
    if (!S.reveal) return;
    var it = curItem();
    S.reveal = false;
    S.picked = [];
    render();
    markSeen(it, false);
  }

  // 手机端不显示底部「遮住答案」按钮：揭晓后短按答案框或解析框（原解析 / AI 解析）重新遮住答案。
  // 超过 450ms 视为长按，位移超过 10px 视为滚动/拖选，已有选区也不触发，避免妨碍复制文字。
  var answerTap = null;
  document.addEventListener("pointerdown", function (e) {
    if (!document.documentElement.classList.contains("compact") || !S.reveal) {
      answerTap = null;
      return;
    }
    var t = e.target;
    if (!t || !t.closest || !t.closest(".answer-zone") || t.closest("button, a")) {
      answerTap = null;
      return;
    }
    answerTap = { x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId };
  });
  document.addEventListener("pointercancel", function () { answerTap = null; });
  document.addEventListener("pointerup", function (e) {
    var a = answerTap;
    answerTap = null;
    if (!a || a.id !== e.pointerId) return;
    if (!document.documentElement.classList.contains("compact") || !S.reveal) return;
    var t = e.target;
    if (!t || !t.closest || !t.closest(".answer-zone") || t.closest("button, a")) return;
    if (Date.now() - a.t > 450) return;
    if (Math.abs(e.clientX - a.x) > 10 || Math.abs(e.clientY - a.y) > 10) return;
    var sel = window.getSelection && String(window.getSelection());
    if (sel && sel.replace(/\s+/g, "")) return;
    e.preventDefault();
    hideRevealedAnswer();
  });

  // 手机端左右滑动切题：题目卡内水平滑动超过阈值切换上下题（左滑下一题、右滑上一题）。
  // 竖直滚动、长按、多点触控、表单输入、答题卡抽屉与顶部信息卡不触发；滑动后吞掉该次落点产生的 click。
  var swipe = null;
  var suppressClickUntil = 0;
  function swipeTargetOk(t) {
    if (!t || !t.closest) return false;
    if (t.closest("input, textarea, select, a, .recite-sheet, .recite-top, .topbar, .doubt-box")) return false;
    return !!t.closest(".recite-card");
  }
  document.addEventListener("pointerdown", function (e) {
    if (e.pointerType === "mouse" || e.isPrimary === false) { swipe = null; return; }
    if (!document.documentElement.classList.contains("compact") || S.mode !== "bank"
        || document.documentElement.classList.contains("drawer-open") || !swipeTargetOk(e.target)) {
      swipe = null;
      return;
    }
    swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now() };
  }, { passive: true });
  document.addEventListener("pointercancel", function () { swipe = null; });
  document.addEventListener("pointerup", function (e) {
    var s = swipe;
    swipe = null;
    if (!s || s.id !== e.pointerId) return;
    if (!document.documentElement.classList.contains("compact") || S.mode !== "bank"
        || document.documentElement.classList.contains("drawer-open")) return;
    if (Date.now() - s.t > 700) return;
    var dx = e.clientX - s.x;
    var dy = e.clientY - s.y;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    var sel = window.getSelection && String(window.getSelection());
    if (sel && sel.replace(/\s+/g, "")) return;
    var delta = dx < 0 ? 1 : -1;
    if (delta > 0 && S.pos >= S.view.length - 1) return;
    if (delta < 0 && S.pos <= 0) return;
    suppressClickUntil = Date.now() + 400;
    go(delta);
  });
  document.addEventListener("click", function (e) {
    if (!suppressClickUntil) return;
    var fresh = Date.now() <= suppressClickUntil;
    suppressClickUntil = 0;
    if (!fresh) return;
    e.stopPropagation();
    e.preventDefault();
  }, true);

  function selectOption(key) {
    var it = curItem();
    if (!it || S.reveal || !it.options || !it.options.some(function (o) { return o.key === key; })) return;
    if (it.type === "multiple") {
      var idx = S.picked.indexOf(key);
      if (idx >= 0) S.picked.splice(idx, 1);
      else S.picked.push(key);
      S.picked.sort();
      render();
      return;
    }
    S.picked = [key];
    S.reveal = true;
    render();
    markSeen(it, true);
  }

  function go(delta) {
    if (!S.view.length) return;
    var n = S.pos + delta;
    if (n < 0 || n >= S.view.length) return;
    saveDoubtsNow(false);
    S.doubtOpen = false;
    S.pos = n;
    applySeenReveal(curItem());
    if (document.documentElement.classList.contains("compact")) S.topOpen = false;
    render();
    scrollToBankTop();
    var it = curItem();
    if (it) savePointer(it.id);
  }

  function resetProgress() {
    if (!window.confirm("清空本库的已看状态、全部标记和疑问？模型生成的解析会保留。")) return;
    clearTimeout(S.doubtTimer);
    S.doubtTimer = 0;
    S.doubtTouched = {};
    S.doubtLs = {};
    S.doubtStatus = {};
    writeLsMap({}, S.bankId);
    postJSON("/api/recite/bank/" + encodeURIComponent(S.bankId) + "/reset", {}).then(function (data) {
      S.stats = data.stats || defaultStats();
      S.items = data.items || [];
      S.bank = data.bank || S.bank;
      S.filter = "all";
      S.pos = 0;
      S.reveal = false;
      S.picked = [];
      S.topOpen = false;
      S.doubtOpen = false;
      S.pointer = "";
      S.randRank = {};
      rebuildView();
      applySeenReveal(curItem());
      render();
      toast("已清空背题进度");
    }).catch(function (e) {
      toast("重置失败：" + (e && e.message || e));
    });
  }

  // ------------------------------------------------------------ 事件

  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest("[data-drawer-toggle]")) {
      setDrawer(!document.documentElement.classList.contains("drawer-open"));
      return;
    }
    if (t.closest("[data-drawer-close]")) { setDrawer(false); return; }
    if (t.closest("#topToggleBtn")) {
      S.topOpen = !S.topOpen;
      render();
      if (S.topOpen) scrollToBankTop();
      return;
    }
    var jump = t.closest("[data-jump]");
    if (jump) { jumpToQuestion(jump.getAttribute("data-jump")); return; }
    var markBtn = t.closest("[data-mark]");
    if (markBtn) {
      e.stopPropagation();
      toggleMark(markBtn.getAttribute("data-mark"));
      return;
    }
    if (t.closest("[data-reveal]")) { toggleReveal(); return; }
    var opt = t.closest("[data-opt]");
    if (opt && S.mode === "bank" && opt.closest(".recite-card")) {
      var sel = window.getSelection && window.getSelection().toString();
      if (!sel) selectOption(opt.getAttribute("data-opt"));
      return;
    }
    if (t.closest("#favBtn")) { toggleFavorite(); return; }
    if (t.closest("#doubtBtn")) { toggleDoubt(t.closest("#doubtBtn").getAttribute("data-doubt")); return; }
    if (t.closest("#unknownBtn")) { toggleUnknown(); return; }
    if (t.closest("#prevBtn")) { go(-1); return; }
    if (t.closest("#nextBtn")) { go(1); return; }
    var f = t.closest("[data-filter]");
    if (f) {
      var oldId = curItem() ? curItem().id : "";
      S.filter = f.getAttribute("data-filter");
      S.reveal = false;
      S.picked = [];
      saveDoubtsNow(false);
      S.doubtOpen = false;
      if (document.documentElement.classList.contains("compact")) S.topOpen = false;
      rebuildView(oldId);
      if (!S.view.length) S.pos = 0;
      applySeenReveal(curItem());
      render();
      scrollToBankTop();
      var fit = curItem();
      if (fit) savePointer(fit.id);
      return;
    }
    if (t.closest("#clearFilter")) {
      saveDoubtsNow(false);
      S.doubtOpen = false;
      S.filter = "all";
      S.pos = 0;
      S.picked = [];
      S.topOpen = false;
      rebuildView();
      applySeenReveal(curItem());
      render();
      scrollToBankTop();
      var cit = curItem();
      if (cit) savePointer(cit.id);
      return;
    }
    if (t.closest("#orderBtn")) {
      saveDoubtsNow(false);
      S.doubtOpen = false;
      S.order = S.order === "random" ? "original" : "random";
      if (S.order === "random") S.randRank = {};
      rebuildView();
      S.pos = 0;
      applySeenReveal(curItem());
      if (document.documentElement.classList.contains("compact")) S.topOpen = false;
      render();
      scrollToBankTop();
      var oit = curItem();
      if (oit) savePointer(oit.id);
      return;
    }
    if (t.closest("#refreshBtn")) {
      if (S.mode === "overview") loadOverview();
      else loadBank(S.bankId, { keep: true, keepReveal: true });
      return;
    }
    if (t.closest("#resetBtn")) { resetProgress(); return; }
    if (t.closest("#retryBtn")) {
      if (S.bankId) loadBank(S.bankId, { initial: true });
      else loadOverview();
      return;
    }
  });

  document.addEventListener("input", function (e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains("doubt-input")) {
      onDoubtInput(t.getAttribute("data-doubt-input"), t.value, S.composing || !!e.isComposing);
    }
  });

  document.addEventListener("compositionstart", function (e) {
    if (e.target && e.target.classList && e.target.classList.contains("doubt-input")) S.composing = true;
  });
  document.addEventListener("compositionend", function (e) {
    if (e.target && e.target.classList && e.target.classList.contains("doubt-input")) {
      S.composing = false;
      onDoubtInput(e.target.getAttribute("data-doubt-input"), e.target.value, false);
    }
  });

  document.addEventListener("focusout", function (e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains("doubt-input")) {
      var qid = t.getAttribute("data-doubt-input");
      if (qid && S.doubtTouched[qid]) saveDoubtsNow(false);
    }
  });

  document.addEventListener("keydown", function (e) {
    if (S.mode !== "bank" || !curItem()) return;
    var tag = String(e.target && e.target.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" && e.target.classList.contains("doubt-input")) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        toggleDoubt(e.target.getAttribute("data-doubt-input"));
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        e.stopPropagation();
        saveDoubtsNow(false);
      }
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === " " || e.key === "Enter") {
      if (tag === "BUTTON" || tag === "A") return; // 交给原生按钮点击
      e.preventDefault();
      toggleReveal();
      return;
    }
    if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); go(1); return; }
    if (!S.reveal) {
      var it = curItem();
      var key = "";
      if (/^[a-zA-Z]$/.test(e.key)) key = e.key.toUpperCase();
      else if (/^[1-9]$/.test(e.key)) {
        var o = (it.options || [])[parseInt(e.key, 10) - 1];
        if (o) key = o.key;
      }
      if (key && (it.options || []).some(function (o) { return o.key === key; })) {
        e.preventDefault();
        selectOption(key);
        return;
      }
    }
    if (e.key === "u" || e.key === "U") { e.preventDefault(); toggleUnknown(); }
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      flushDoubtsBeacon();
      return;
    }
    if (S.mode === "bank" && S.bankId) loadBank(S.bankId, { keep: true, keepReveal: true });
    else if (S.mode === "overview") loadOverview();
  });
  window.addEventListener("pagehide", flushDoubtsBeacon);
  window.addEventListener("beforeunload", flushDoubtsBeacon);

  var params = new URLSearchParams(window.location.search);
  var bankParam = params.get("bank") || params.get("id") || "";
  if (bankParam) loadBank(bankParam, { initial: true });
  else loadOverview();
})();