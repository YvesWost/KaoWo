/* KaoWo 背题模式：默认遮答案、存疑选项 ?、不会做标记、筛选与模型解析展示。
 * 只读写 /api/recite/*，不创建考场、不写 data/sessions。 */
(function () {
  "use strict";

  var COMPACT_MQ = "(max-width: 900px), (min-aspect-ratio: 3/2) and (max-height: 620px)";
  var compactMql = window.matchMedia ? window.matchMedia(COMPACT_MQ) : null;
  function syncCompact() {
    document.documentElement.classList.toggle("compact", compactMql ? compactMql.matches : false);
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
    return { total: 0, viewed: 0, unknown: 0, marked_question: 0, marked_option: 0, pending_explain: 0, explained: 0 };
  }

  var S = {
    mode: "", bankId: "", bank: null, stats: defaultStats(), items: [],
    view: [], pos: 0, filter: "all", order: "original", randRank: {},
    reveal: false, loading: false, error: "", reqSeq: 0, appliedSeq: 0, seenThis: {}
  };
  var overviewRows = [];

  function isMarked(it) {
    var p = it.progress || {};
    return !!(p.unknown || (p.marks && p.marks.length));
  }
  function isFresh(it) {
    return !!(it.explanation && it.explanation.state === "fresh");
  }
  function isPending(it) {
    return isMarked(it) && !isFresh(it);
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
      case "done": return isMarked(it) && isFresh(it);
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
      else if (key === "done" && isMarked(it) && isFresh(it)) n++;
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

  // ------------------------------------------------------------ 载入

  function loadOverview() {
    S.mode = "overview";
    S.loading = true;
    S.error = "";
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
    var initial = !S.bankId || opts.initial;
    if (initial) {
      S.bankId = bankId;
      S.filter = "all";
      S.order = "original";
      S.randRank = {};
      S.pos = 0;
      S.reveal = false;
      S.seenThis = {};
    }
    var oldId = curItem() ? curItem().id : "";
    var oldReveal = S.reveal;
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
      var keepId = opts.keep ? oldId : "";
      rebuildView(keepId);
      if (opts.keep && opts.keepReveal && keepId && curItem() && curItem().id === keepId) {
        S.reveal = oldReveal;
      } else {
        S.reveal = false;
      }
      render();
    }).catch(function (e) {
      S.loading = false;
      S.error = String(e && e.message || e);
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
        '<div style="padding:16px 18px"><button class="btn" id="retryBtn">重试</button> <a class="btn" href="/recite">返回总览</a></div></section>';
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
      '<span class="sub">默认遮答案 · 标记不会做 / 存疑选项 · 背完让助手统一解析</span>' +
      '<span class="spacer"></span><button class="btn sm" id="refreshBtn">刷新</button></div>';
    if (S.error) {
      html += '<div class="err-tip">加载失败：' + esc(S.error) + '</div>';
    }
    if (!overviewRows.length) {
      html += '<div class="empty-tip">还没有题库。先在首页导入题库后再来背题。</div>';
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
    if (isMarked(it)) {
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

    var html = '<div class="recite-top">' +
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
    if (num(st.pending_explain) > 0) {
      html += '<div class="pending-bar"><span>已标记 ' + num(st.pending_explain) +
        ' 题待解析。回到对话里让助手解析本库标记题即可批量生成并回写。</span>' +
        '<button class="btn sm" id="copyPrompt">复制解析指令</button></div>';
    }
    html += '<div class="filterbar"><div class="chips">' + chips + '</div>' +
      '<button class="btn sm" id="orderBtn">顺序：' + (S.order === "random" ? "随机" : "原序") + '</button></div></div>';

    var it = curItem();
    if (!it) {
      html += '<div class="recite-card"><div class="empty-filter">当前筛选下没有题目<br>' +
        '<button class="btn" id="clearFilter">显示全部</button></div></div>';
      app.innerHTML = html;
      return;
    }

    var p = it.progress || {};
    var marks = p.marks || [];
    var multi = it.type === "multiple";
    var body = "";
    if (it.options && it.options.length) {
      body = '<div class="options">' + it.options.map(function (o) {
        var mk = marks.indexOf(o.key) >= 0;
        var right = S.reveal && (it.answer || []).indexOf(o.key) >= 0;
        var cls = "opt" + (right ? " o-green" : "") + (mk ? " has-mark" : "");
        return '<div class="' + cls + '" data-opt="' + esc(o.key) + '">' +
          '<span class="dot' + (multi ? " square" : "") + '"></span>' +
          (isLetter(o.key) ? '<span class="key">' + esc(o.key) + '</span>' : '') +
          '<span class="txt">' + esc(o.text) + '</span>' +
          (right ? '<span class="ans-tick">正确答案</span>' : '') +
          '<button class="markbtn' + (mk ? " on" : "") + '" data-mark="' + esc(o.key) +
            '" title="标记这个选项存疑" aria-pressed="' + (mk ? "true" : "false") + '">?</button>' +
        '</div>';
      }).join("") + '</div>';
    }

    var answerZone = '<div class="answer-zone">';
    if (!S.reveal) {
      answerZone += '<div class="answer-lock">' +
        '<button class="btn primary reveal-btn" data-reveal>显示答案</button>' +
      '</div>';
    } else {
      var isText = it.type === "fill" || it.type === "short";
      answerZone += '<div class="answer-box">' +
        '<div class="answer-line"><span class="lbl">' + (isText ? "参考答案" : "正确答案") + '</span>' +
        '<b class="val">' + esc(it.answer_text) + '</b></div>' +
      '</div>' + originalExplainHtml(it) + aiExplainHtml(it);
    }
    answerZone += '</div>';

    var foot = '<div class="recite-foot">' +
      '<div class="nav-group">' +
        '<button class="btn" id="prevBtn"' + (S.pos <= 0 ? " disabled" : "") + '>上一题</button>' +
        '<button class="btn" id="nextBtn"' + (S.pos >= S.view.length - 1 ? " disabled" : "") + '>下一题</button>' +
      '</div>' +
      (S.reveal ? '<button class="btn reveal-btn on" data-reveal>遮住答案</button>' : '') +
      '<button class="unknown-btn' + (p.unknown ? " on" : "") + '" id="unknownBtn" title="标记整题不会做">' +
        '不会做' + (p.unknown ? " ✓" : "") + '</button>' +
    '</div>';

    html += '<article class="recite-card">' +
      '<div class="qhead">' +
        '<span class="no">第 ' + num(it.no) + ' 题</span><span class="sep">/</span>' +
        '<span>' + esc(it.type_label) + '</span><span class="sep">·</span><span>' + esc(it.score) + ' 分</span>' +
        statusBadges(it) +
        '<span class="score">' + (S.pos + 1) + ' / ' + S.view.length + '</span>' +
      '</div>' +
      '<div class="stem">' + esc(it.stem) + '</div>' +
      body + answerZone + foot +
    '</article>';

    app.innerHTML = html;
    renderMath(app);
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
            if (S.items[i].id === resp.item.id) { S.items[i] = resp.item; break; }
          }
        }
        rebuildView(qid);
        render();
        return resp;
      })
      .catch(function (e) {
        toast("保存失败：" + (e && e.message || e));
        loadBank(S.bankId, { keep: true, keepReveal: S.reveal });
      });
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

  function toggleReveal() {
    var it = curItem();
    if (!it) return;
    S.reveal = !S.reveal;
    render();
    if (S.reveal && !S.seenThis[it.id]) {
      S.seenThis[it.id] = true;
      postProgress(it.id, { action: "view" });
    }
  }

  function go(delta) {
    if (!S.view.length) return;
    var n = S.pos + delta;
    if (n < 0 || n >= S.view.length) return;
    S.pos = n;
    S.reveal = false;
    render();
    try { window.scrollTo({ top: 0, behavior: "smooth" }); } catch (e) { window.scrollTo(0, 0); }
  }

  function resetProgress() {
    if (!window.confirm("清空本库的已看次数和全部标记？模型生成的解析会保留。")) return;
    postJSON("/api/recite/bank/" + encodeURIComponent(S.bankId) + "/reset", {}).then(function (data) {
      S.stats = data.stats || defaultStats();
      S.items = data.items || [];
      S.bank = data.bank || S.bank;
      S.filter = "all";
      S.pos = 0;
      S.reveal = false;
      S.seenThis = {};
      S.randRank = {};
      rebuildView();
      render();
      toast("已清空背题进度");
    }).catch(function (e) {
      toast("重置失败：" + (e && e.message || e));
    });
  }

  function copyPrompt() {
    var id = S.bankId;
    var title = S.bank ? (S.bank.title || S.bank.id) : id;
    var text = '请调用 get_recite_marked("' + id + '") 获取《' + title +
      '》的标记题并批量生成解析，随后调用 save_recite_explanations("' + id + '", items) 回写。';
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (e) {}
      ta.remove();
      toast("解析指令已复制");
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast("解析指令已复制");
      }, fallback);
    } else {
      fallback();
    }
  }

  // ------------------------------------------------------------ 事件

  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var markBtn = t.closest("[data-mark]");
    if (markBtn) {
      e.stopPropagation();
      toggleMark(markBtn.getAttribute("data-mark"));
      return;
    }
    if (t.closest("[data-reveal]")) { toggleReveal(); return; }
    if (t.closest("#unknownBtn")) { toggleUnknown(); return; }
    if (t.closest("#prevBtn")) { go(-1); return; }
    if (t.closest("#nextBtn")) { go(1); return; }
    var f = t.closest("[data-filter]");
    if (f) {
      var oldId = curItem() ? curItem().id : "";
      S.filter = f.getAttribute("data-filter");
      S.reveal = false;
      rebuildView(oldId);
      if (!S.view.length) S.pos = 0;
      render();
      return;
    }
    if (t.closest("#clearFilter")) {
      S.filter = "all";
      S.pos = 0;
      S.reveal = false;
      rebuildView();
      render();
      return;
    }
    if (t.closest("#orderBtn")) {
      S.order = S.order === "random" ? "original" : "random";
      if (S.order === "random") S.randRank = {};
      rebuildView();
      S.pos = 0;
      S.reveal = false;
      render();
      return;
    }
    if (t.closest("#refreshBtn")) {
      if (S.mode === "overview") loadOverview();
      else loadBank(S.bankId, { keep: true, keepReveal: true });
      return;
    }
    if (t.closest("#resetBtn")) { resetProgress(); return; }
    if (t.closest("#copyPrompt")) { copyPrompt(); return; }
    if (t.closest("#retryBtn")) {
      if (S.bankId) loadBank(S.bankId, { initial: true });
      else loadOverview();
      return;
    }
  });

  document.addEventListener("keydown", function (e) {
    if (S.mode !== "bank" || !curItem()) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    var tag = String(e.target && e.target.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === " " || e.key === "Enter") {
      if (tag === "BUTTON" || tag === "A") return; // 交给原生按钮点击
      e.preventDefault();
      toggleReveal();
      return;
    }
    if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); go(1); return; }
    if (e.key === "u" || e.key === "U") { e.preventDefault(); toggleUnknown(); }
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) return;
    if (S.mode === "bank" && S.bankId) loadBank(S.bankId, { keep: true, keepReveal: true });
    else if (S.mode === "overview") loadOverview();
  });

  var params = new URLSearchParams(window.location.search);
  var bankParam = params.get("bank") || params.get("id") || "";
  if (bankParam) loadBank(bankParam, { initial: true });
  else loadOverview();
})();