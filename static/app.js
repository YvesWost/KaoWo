(function () {
  "use strict";

  var sid = location.pathname.split("/").filter(Boolean).pop();
  var app = document.getElementById("app");
  var modalRoot = document.getElementById("modal-root");
  var LS_KEY = "exam:" + sid;

  var state = { data: null, idx: 0, answers: {}, doubts: {}, running: false, saveTimer: null, result: null, filter: "all", touched: {}, doubtTouched: {}, doubtOpen: {}, doubtStatus: {}, mode: "single", warned: false, scrollLockUntil: 0, scrollLockIdx: -1 };
  var lastSave = 0;

  // 本轮真正被用户改动过的题号。取消选择 / 清空填写都会让作答变成空对象，
  // 服务端不能把"空"当成"没改动"，所以必须显式告诉它哪些题要以本次为准。
  function markTouched(qid) {
    if (qid) state.touched[qid] = true;
  }
  function touchedKeys(obj) {
    return Object.keys(obj || {});
  }
  function doubtKeys(obj) {
    return Object.keys(obj || {});
  }

  // ------------------------------------------------------------ 外观
  // 明暗切换按钮已移入调色盘，主题（含 data-theme）完全由 theme.js 管理，这里只留配色入口。
  // 顶栏 / 抽屉 / 结果页共用；圆点用 var(--blue)，自动跟随当前主色。
  function paletteBtnHtml() {
    return '<button class="btn ghost theme-btn" data-palette-toggle title="主题配色：自定义主题色">' +
      '<i class="kw-dot"></i>配色</button>';
  }

  // ------------------------------------------------------------ 窄屏抽屉（纯布局，不碰作答逻辑）
  // 宽度不足，或宽高比过大且屏幕过矮（横屏手机）时启用紧凑布局
  var COMPACT_MQ = "(max-width: 900px), (min-aspect-ratio: 3/2) and (max-height: 620px)";
  var compactMql = window.matchMedia ? window.matchMedia(COMPACT_MQ) : null;

  function setDrawer(open) {
    document.documentElement.classList.toggle("drawer-open", !!open);
    [].forEach.call(document.querySelectorAll("[data-drawer-toggle] .db-label"), function (el) {
      el.textContent = open ? "收起" : "题号";
    });
  }
  function syncCompact() {
    var compact = compactMql ? compactMql.matches : false;
    document.documentElement.classList.toggle("compact", compact);
    if (!compact) setDrawer(false);   // 回到宽屏：卡片恢复常驻，清掉抽屉状态
  }
  function initCompact() {
    if (!compactMql) return;
    syncCompact();
    if (compactMql.addEventListener) compactMql.addEventListener("change", syncCompact);
    else if (compactMql.addListener) compactMql.addListener(syncCompact);
  }
  initCompact();

  function drawerBtnHtml() {
    return '<button class="btn ghost drawer-btn" data-drawer-toggle title="显示 / 隐藏题号卡片">' +
      '<span class="db-icon"></span><span class="db-label">题号</span></button>';
  }
  function drawerHeadHtml(titleText) {
    return '<div class="drawer-head">' +
      '<div class="drawer-title">' + esc(titleText) + "</div>" +
      '<div class="drawer-tools">' + paletteBtnHtml() +
        '<button class="drawer-close" data-drawer-close>收起</button>' +
      "</div>" +
    "</div>";
  }
  function drawerMaskHtml() { return '<div class="drawer-mask" data-drawer-close></div>'; }

  // ------------------------------------------------------------ 工具

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // ------------------------------------------------------------ LaTeX 公式（KaTeX 本地资源，离线可用）
  // 只处理 $...$ / $$...$$ / \(...\) / \[...\]；坏公式保留原文，不让整题崩。
  var MATH_DELIMS = [
    { left: "$$", right: "$$", display: true },
    { left: "\\[", right: "\\]", display: true },
    { left: "$", right: "$", display: false },
    { left: "\\(", right: "\\)", display: false }
  ];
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
    } catch (e) { /* 渲染失败不影响作答 */ }
  }

  function toast(msg) {
    var el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove("show"); }, 2200);
  }

  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    var mm = String(m).padStart(2, "0"), ss = String(s).padStart(2, "0");
    return h > 0 ? h + ":" + mm + ":" + ss : mm + ":" + ss;
  }

  function fmtDuration(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(sec / 60);
    return (m > 0 ? m + " 分 " : "") + (sec % 60) + " 秒";
  }

  function isLetter(k) { return /^[A-H]$/.test(k); }

  function blank() {
    return { picked: [], marks: [], unknown: false, text: "", seconds: 0 };
  }

  function ans(qid) {
    if (!state.answers[qid]) state.answers[qid] = blank();
    var a = state.answers[qid];
    if (!Array.isArray(a.picked)) a.picked = [];
    if (!Array.isArray(a.marks)) a.marks = [];
    if (typeof a.text !== "string") a.text = "";
    a.unknown = !!a.unknown;
    a.seconds = a.seconds || 0;
    return a;
  }

  function curQ() { return state.data.questions[state.idx]; }

  function answered(a) {
    return a.picked.length > 0 || String(a.text || "").trim().length > 0;
  }

  function doubtText(qid) {
    var v = state.doubts[qid];
    return typeof v === "string" ? v : "";
  }
  function hasDoubt(qid) {
    return !!doubtText(qid).trim();
  }
  function markDoubtTouched(qid) {
    if (qid) state.doubtTouched[qid] = true;
  }
  function doubtStatusLabel(qid) {
    var s = state.doubtStatus[qid];
    if (s === "saving") return "正在保存…";
    if (s === "error") return "保存失败，已存本地";
    if (s === "saved" || hasDoubt(qid)) return "已自动保存";
    return "输入后自动保存";
  }
  function updateDoubtBtns(qid) {
    var has = hasDoubt(qid);
    [].forEach.call(document.querySelectorAll(".doubt-btn"), function (btn) {
      if (btn.getAttribute("data-doubt") !== qid) return;
      btn.classList.toggle("has", has);
      btn.title = has ? "已有疑问" : "记录对这道题的疑问";
      btn.setAttribute("aria-label", btn.title);
    });
  }
  function updateDoubtStatusDom(qid) {
    [].forEach.call(document.querySelectorAll(".doubt-status"), function (el) {
      if (el.getAttribute("data-doubt-status") === qid) el.textContent = doubtStatusLabel(qid);
    });
  }

  // ------------------------------------------------------------ 初始化

  var syncTimer = null;

  async function init() {
    var res = await fetch("/api/session/" + sid);
    if (!res.ok) {
      app.innerHTML = '<div class="loading">找不到这场考试，可能已结束。</div>';
      return;
    }
    state.data = await res.json();
    state.answers = state.data.answers || {};
    state.doubts = {};
    var rawDoubts = state.data.doubts || {};
    Object.keys(rawDoubts).forEach(function (qid) {
      if (typeof rawDoubts[qid] === "string" && rawDoubts[qid].trim()) {
        state.doubts[qid] = rawDoubts[qid];
      }
    });
    state.doubtOpen = {};
    state.doubtStatus = {};
    state.idx = Math.min(state.data.current || 0, state.data.questions.length - 1);

    if (state.data.status === "submitted") { loadResult(); return; }

    restoreLocal();
    state.running = true;
    renderExam();
    startTimer();
    setInterval(function () {
      if (!state.running) return;
      if (!document.hidden) ans(curQ().id).seconds++;
      if (Date.now() - lastSave > 20000) save(true);
    }, 1000);
    startCrossDeviceSync();
  }

  // ------------------------------------------------------------ 跨设备同步
  // 电脑答一半换手机：手机加载到的可能是几分钟前的快照。服务端已按题合并，不会让旧快照
  // 覆盖新答案；这里再把服务端最新的 answers 定期拉回来，让另一台设备答的题也显示在本页。

  function mergeRemote(remote, skip) {
    var changed = [];
    if (!remote || typeof remote !== "object") return changed;
    Object.keys(remote).forEach(function (qid) {
      if (skip && skip[qid]) return;  // 刚改过、结果还没确认的题，不许被远端数据回填
      var r = remote[qid];
      if (!r || typeof r !== "object") return;
      var cur = state.answers[qid];
      var curEmpty = !cur || (!cur.picked.length && !String(cur.text || "").trim() && !cur.unknown);
      var rFilled = (r.picked && r.picked.length) || String(r.text || "").trim() || r.unknown;
      if (curEmpty && rFilled) {
        state.answers[qid] = r;
        changed.push(qid);
      } else if (cur && r.marks && r.marks.length && !cur.marks.length) {
        cur.marks = r.marks.slice();
        changed.push(qid);
      }
    });
    return changed;
  }

  function refreshAfterRemote(qids) {
    if (state.mode === "all") {
      (qids || []).forEach(function (qid) {
        for (var i = 0; i < state.data.questions.length; i++) {
          if (state.data.questions[i].id === qid) { refreshAllCard(i); break; }
        }
      });
      renderSheet();
    } else {
      renderQuestion();
      renderSheet();
    }
  }

  function doubtFocused(qid) {
    var el = document.activeElement;
    return !!(el && el.classList && el.classList.contains("doubt-input") &&
      el.getAttribute("data-doubt-input") === qid);
  }

  function mergeRemoteDoubts(remote, skip) {
    var changed = [];
    if (!remote || typeof remote !== "object") return changed;
    var keys = {};
    Object.keys(remote).forEach(function (qid) { keys[qid] = true; });
    Object.keys(state.doubts).forEach(function (qid) { keys[qid] = true; });
    Object.keys(keys).forEach(function (qid) {
      if (skip && skip[qid]) return;
      if (doubtFocused(qid)) return;
      var r = typeof remote[qid] === "string" ? remote[qid] : "";
      var cur = doubtText(qid);
      if (r === cur) return;
      if (r.trim()) state.doubts[qid] = r;
      else delete state.doubts[qid];
      changed.push(qid);
    });
    return changed;
  }

  function refreshDoubtAfterRemote(qids) {
    if (!qids || !qids.length) return;
    if (state.mode === "all") {
      qids.forEach(function (qid) {
        if (doubtFocused(qid)) return;
        for (var i = 0; i < state.data.questions.length; i++) {
          if (state.data.questions[i].id === qid) { refreshAllCard(i); break; }
        }
      });
      renderSheet();
      return;
    }
    var q = curQ();
    if (q && qids.indexOf(q.id) >= 0) {
      updateDoubtBtns(q.id);
      updateDoubtStatusDom(q.id);
      var ta = document.getElementById("doubtInput");
      if (ta && !doubtFocused(q.id)) ta.value = doubtText(q.id);
    }
    renderSheet();
  }

  function startCrossDeviceSync() {
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = setInterval(function () {
      if (!state.running || document.hidden) return;
      fetch("/api/session/" + sid).then(function (res) {
        return res.ok ? res.json() : null;
      }).then(function (data) {
        if (!data || !state.running) return;
        if (data.status === "submitted") { state.running = false; loadResult(); return; }
        var changed = mergeRemote(data.answers, state.touched);
        if (changed.length) refreshAfterRemote(changed);
        if (data.doubts) {
          var dchanged = mergeRemoteDoubts(data.doubts, state.doubtTouched);
          if (dchanged.length) refreshDoubtAfterRemote(dchanged);
        }
        if (state.data.timed && data.deadline) state.data.deadline = data.deadline;
      }).catch(function () { /* 离线时静默 */ });
    }, 15000);
  }

  function restoreLocal() {
    try {
      var raw = JSON.parse(localStorage.getItem(LS_KEY) || "null");
      if (!raw || (!raw.answers && !raw.doubts)) return;
      if (raw.answers) {
        Object.keys(raw.answers).forEach(function (qid) {
          var cur = state.answers[qid];
          var empty = !cur || (!cur.picked.length && !String(cur.text || "").trim() && !cur.unknown);
          if (empty) state.answers[qid] = raw.answers[qid];
        });
      }
      if (raw.doubts && typeof raw.doubts === "object") {
        Object.keys(raw.doubts).forEach(function (qid) {
          var v = raw.doubts[qid];
          if (typeof v === "string" && v.trim() && !doubtText(qid).trim()) {
            state.doubts[qid] = v;
            markDoubtTouched(qid);  // 本地有未上传的疑问，交给下一次保存补发
          }
        });
      }
      if (typeof raw.idx === "number" && raw.idx >= 0) state.idx = raw.idx;
    } catch (e) { /* 忽略损坏的本地缓存 */ }
  }

  // ------------------------------------------------------------ 考试界面

  function renderExam() {
    var all = state.mode === "all";
    app.innerHTML =
      '<header class="topbar">' +
        '<div class="brand"><span class="mark">考</span><span class="ttl">' + esc(state.data.title) + "</span></div>" +
        '<div class="tools">' +
          '<span class="savestate" id="savestate"></span>' +
          '<span class="progress" id="progress"></span>' +
          '<span class="timer' + (state.data.timed ? "" : " plain") + '" id="timer">' +
            (state.data.timed ? fmtClock(state.data.remaining) : "不限时") + "</span>" +
          '<button class="btn primary" id="submitBtn">交卷</button>' +
          paletteBtnHtml() +
          drawerBtnHtml() +
        "</div>" +
      "</header>" +
      drawerMaskHtml() +
      '<main class="exam' + (all ? " exam-all" : "") + '">' +
        '<section class="' + (all ? "all-list" : "panel") + '" id="panel"></section>' +
        '<aside class="sheet answer-sheet">' +
          drawerHeadHtml(state.data.title) +
          '<div class="sheet-head">' +
            '<button class="sheet-title-btn" id="openOverviewBtn" type="button">答题卡</button>' +
            '<span id="sheetCount"></span>' +
          "</div>" +
          '<div class="grid" id="grid"></div>' +
          '<div class="legend">' +
            '<span><i class="lg-done"></i>已答</span>' +
            '<span><i class="lg-todo"></i>未答</span>' +
            '<span><i class="lg-mark"></i>有存疑选项</span>' +
            '<span><i class="lg-doubt"></i>有疑问</span>' +
            '<span><i class="lg-unknown"></i>不会做</span>' +
          "</div>" +
        "</aside>" +
      "</main>";

    document.getElementById("submitBtn").onclick = askSubmit;
    document.getElementById("openOverviewBtn").onclick = toggleMode;
    document.getElementById("grid").onclick = function (e) {
      var cell = e.target.closest(".cell");
      if (cell) { setDrawer(false); go(Number(cell.dataset.i)); }
    };
    var panel = document.getElementById("panel");
    panel.onclick = onPanelClick;
    panel.onkeydown = onPanelKeydown;
    panel.onfocusout = onPanelFocusOut;
    if (all) {
      panel.oninput = onAllInput;
      renderAllQuestions();
      renderSheet();
      scrollToCard(state.idx, false);
      ensureActiveCellVisible(false);
    } else {
      renderQuestion();
      renderSheet();
      ensureActiveCellVisible(false);
    }
    setDrawer(false);
  }

  function renderQuestion() {
    var q = curQ(), a = ans(q.id), n = state.data.questions.length;
    var doubt = doubtText(q.id), doubtOpen = !!state.doubtOpen[q.id];
    var headMark = a.marks.length
      ? '<span class="sep">·</span><span style="color:var(--amber)">已标 ' + a.marks.length + " 个存疑选项</span>"
      : "";

    var body = "";
    if (q.type === "fill") {
      body = '<input class="field" id="textInput" type="text" autocomplete="off" placeholder="填写答案" value="' + esc(a.text) + '">';
    } else if (q.type === "short") {
      body = '<textarea class="field" id="textInput" placeholder="写下你的答案，交卷后由老师批改">' + esc(a.text) + "</textarea>";
    } else {
      body = '<div class="options">' + q.options.map(function (o) {
        var sel = a.picked.indexOf(o.key) >= 0;
        var mk = a.marks.indexOf(o.key) >= 0;
        return '<div class="opt' + (sel ? " selected" : "") + '" data-k="' + esc(o.key) + '">' +
          '<span class="dot' + (q.type === "multiple" ? " square" : "") + '"></span>' +
          (isLetter(o.key) ? '<span class="key">' + esc(o.key) + "</span>" : "") +
          '<span class="txt">' + esc(o.text) + "</span>" +
          '<button class="markbtn' + (mk ? " on" : "") + '" data-mark="' + esc(o.key) +
            '" title="标记这个选项没掌握（可与是否选中无关）">?</button>' +
        "</div>";
      }).join("") + "</div>";
    }

    document.getElementById("panel").innerHTML =
      '<div class="qhead">' +
        '<span class="no">第 ' + (state.idx + 1) + " 题</span>" +
        '<span class="sep">/</span><span>' + esc(q.type_label) + "</span>" +
        '<span class="sep">·</span><span>' + q.score + " 分</span>" +
        headMark +
        '<span class="score">共 ' + n + " 题</span>" +
      "</div>" +
      '<div class="stem">' + esc(q.stem) + "</div>" +
      body +
      '<div class="qfoot">' +
        '<div class="nav-group">' +
          '<button class="btn" id="prevBtn"' + (state.idx === 0 ? " disabled" : "") + ">上一题</button>" +
          '<button class="btn" id="nextBtn"' + (state.idx === n - 1 ? " disabled" : "") + ">下一题</button>" +
        "</div>" +
        '<div class="foot-actions">' +
          '<button class="doubt-btn' + (doubt.trim() ? " has" : "") + '" id="doubtBtn" type="button" ' +
            'data-doubt="' + esc(q.id) + '" aria-expanded="' + (doubtOpen ? "true" : "false") + '" ' +
            'title="' + (doubt.trim() ? "已有疑问" : "记录对这道题的疑问") + '">疑问</button>' +
          '<button class="unknown-btn' + (a.unknown ? " on" : "") + '" id="unknownBtn" title="不会做：本题按 0 分计">' +
            "不会做" + (a.unknown ? " ✓" : "") + "</button>" +
        "</div>" +
      "</div>" +
      (doubtOpen
        ? '<div class="doubt-box" id="doubtBox">' +
            '<textarea class="doubt-input" id="doubtInput" data-doubt-input="' + esc(q.id) + '" maxlength="2000" ' +
              'aria-label="对本题的疑问" placeholder="这题哪里不明白？例如：C 和 D 的区别 / 为什么不是 B">' +
              esc(doubt) + "</textarea>" +
            '<div class="doubt-status" id="doubtStatus" data-doubt-status="' + esc(q.id) + '">' +
              esc(doubtStatusLabel(q.id)) + "</div>" +
          "</div>"
        : "");

    var panel = document.getElementById("panel");
    renderMath(panel);

    var input = document.getElementById("textInput");
    if (input) {
      input.oninput = function () {
        var a2 = ans(q.id);
        a2.text = input.value;
        if (a2.text.trim()) a2.unknown = false;
        markTouched(q.id);
        renderSheet();
        scheduleSave();
      };
    }
    var doubtInput = document.getElementById("doubtInput");
    if (doubtInput) {
      doubtInput.oninput = function () { onDoubtInput(q.id, doubtInput.value); };
      doubtInput.onblur = function () { if (state.doubtTouched[q.id]) save(true); };
    }
  }

  function eventQuestion(e) {
    var card = e.target.closest ? e.target.closest(".all-card") : null;
    if (card && card.dataset.i != null) {
      var i = Number(card.dataset.i);
      return { i: i, q: state.data.questions[i], a: ans(state.data.questions[i].id) };
    }
    if (state.mode === "single") return { i: state.idx, q: curQ(), a: ans(curQ().id) };
    return null;
  }

  function findQIndex(qid) {
    for (var i = 0; i < state.data.questions.length; i++) {
      if (state.data.questions[i].id === qid) return i;
    }
    return -1;
  }

  function focusDoubtInput(qid) {
    var el = null;
    [].forEach.call(document.querySelectorAll(".doubt-input"), function (x) {
      if (x.getAttribute("data-doubt-input") === qid) el = x;
    });
    if (!el) return;
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    var compact = document.documentElement.classList.contains("compact");
    if (compact || state.mode === "all") {
      setTimeout(function () {
        try { el.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
        catch (e) { el.scrollIntoView(false); }
      }, 60);
    }
  }

  function toggleDoubt(qid, i) {
    if (!qid) return;
    if (state.doubtOpen[qid]) delete state.doubtOpen[qid];
    else state.doubtOpen[qid] = true;
    var open = !!state.doubtOpen[qid];
    if (state.mode === "all") {
      if (i == null || isNaN(i)) i = findQIndex(qid);
      if (i >= 0) refreshAllCard(i);
      if (open) setTimeout(function () { focusDoubtInput(qid); }, 0);
    } else {
      renderQuestion();
      if (open) setTimeout(function () { focusDoubtInput(qid); }, 0);
    }
  }

  function collapseDoubt(qid) {
    if (!qid || !state.doubtOpen[qid]) return;
    delete state.doubtOpen[qid];
    if (state.mode === "all") {
      var i = findQIndex(qid);
      if (i >= 0) {
        refreshAllCard(i);
        var card = document.getElementById("allq-" + i);
        var b = card && card.querySelector(".doubt-btn");
        if (b) b.focus();
      }
    } else {
      renderQuestion();
      var btn = document.getElementById("doubtBtn");
      if (btn) btn.focus();
    }
  }

  function onDoubtInput(qid, value) {
    if (!qid) return;
    var had = hasDoubt(qid);
    state.doubts[qid] = value;
    var has = !!value.trim();
    markDoubtTouched(qid);
    state.doubtStatus[qid] = "saving";
    updateDoubtStatusDom(qid);
    if (had !== has) {
      updateDoubtBtns(qid);
      renderSheet();
    }
    scheduleSave(500);
  }

  function onPanelKeydown(e) {
    if (e.key !== "Escape") return;
    var t = e.target;
    if (!t || !t.classList || !t.classList.contains("doubt-input")) return;
    var qid = t.getAttribute("data-doubt-input");
    if (!qid) return;
    e.preventDefault();
    e.stopPropagation();
    collapseDoubt(qid);
  }

  function onPanelFocusOut(e) {
    var t = e.target;
    if (!t || !t.classList || !t.classList.contains("doubt-input")) return;
    var qid = t.getAttribute("data-doubt-input");
    if (qid && state.doubtTouched[qid]) save(true);
  }

  function onPanelClick(e) {
    // 全览模式下点击任意题卡/选项，把「当前题」同步到这张卡
    var card = e.target.closest ? e.target.closest(".all-card") : null;
    if (card && card.dataset.i != null) {
      var ci = Number(card.dataset.i);
      if (ci !== state.idx) { state.idx = ci; updateCurrentCell(); }
    }
    var doubtBtn = e.target.closest ? e.target.closest(".doubt-btn") : null;
    if (doubtBtn) {
      e.stopPropagation();
      var dqid = doubtBtn.getAttribute("data-doubt");
      var di = doubtBtn.getAttribute("data-i");
      toggleDoubt(dqid, di != null ? Number(di) : null);
      return;
    }
    var info = eventQuestion(e);
    if (!info) return;
    var q = info.q, a = info.a, i = info.i;
    // 拖选/复制选项文字时不要误改答案；新一次 mousedown 会自动清除旧选区
    var sel = window.getSelection && window.getSelection().toString();
    if (sel) return;
    var markBtn = e.target.closest(".markbtn");
    if (markBtn) {
      e.stopPropagation();
      toggleMark(a, markBtn.dataset.mark, q, i);
      return;
    }
    var opt = e.target.closest(".opt");
    if (opt) { pick(a, q, opt.dataset.k, i); return; }
    if (state.mode === "single") {
      var id = e.target.id;
      if (id === "prevBtn") return go(state.idx - 1);
      if (id === "nextBtn") return go(state.idx + 1);
      if (id === "unknownBtn") return toggleUnknown(a, q, i);
    } else if (e.target.closest("[data-unknown]")) {
      toggleUnknown(a, q, i);
    }
  }

  function afterAnswerChange(qi, qid) {
    if (qi == null) qi = state.idx;
    if (state.mode === "all") {
      refreshAllCard(qi);
      renderSheet();
    } else {
      renderQuestion();
      renderSheet();
    }
  }

  function pick(a, q, key, qi) {
    if (a.unknown) a.unknown = false;
    if (q.type === "multiple") {
      var i = a.picked.indexOf(key);
      if (i >= 0) a.picked.splice(i, 1); else a.picked.push(key);
      a.picked.sort();
    } else {
      a.picked = a.picked.length === 1 && a.picked[0] === key ? [] : [key];
    }
    markTouched(q.id);  // 单选再点一次是取消，必须让服务端知道这是清空而不是没改
    afterAnswerChange(qi, q.id);
    scheduleSave();
  }

  function toggleMark(a, key, q, qi) {
    if (!q) q = curQ();
    var i = a.marks.indexOf(key);
    if (i >= 0) a.marks.splice(i, 1); else a.marks.push(key);
    a.marks.sort();
    markTouched(q.id);  // 取消存疑标记同样要落盘
    afterAnswerChange(qi, q.id);
    scheduleSave();
  }

  function toggleUnknown(a, q, i) {
    if (!q) q = curQ();
    if (i == null) i = state.idx;
    a.unknown = !a.unknown;
    markTouched(q.id);
    if (a.unknown && i < state.data.questions.length - 1) {
      if (state.mode === "all") refreshAllCard(i);
      go(i + 1);          // 标记不会做后直接进入下一题，作答内容原样保留
      save(false);        // 立即落盘，避免刚标记就关页面丢状态
      return;
    }
    if (state.mode === "all") refreshAllCard(i);
    else renderQuestion();
    renderSheet();
    save(false);
  }

  // 右侧答题卡内的当前题格子：不在可视框内时平滑滚到框内居中位置
  var cellRevealRaf = 0;
  function ensureActiveCellVisible(smooth) {
    var grid = document.getElementById("grid");
    if (!grid) return;
    var cell = grid.querySelector('.cell[data-i="' + state.idx + '"]');
    if (!cell) return;
    var compact = document.documentElement.classList.contains("compact");
    var box = compact ? (grid.closest(".answer-sheet") || grid) : grid;
    var br = box.getBoundingClientRect();
    var cr = cell.getBoundingClientRect();
    // 完整在框内就不动；只被裁掉一部分或完全在框外才滚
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

  function go(i) {
    if (i < 0 || i >= state.data.questions.length) return;
    state.idx = i;
    if (state.mode === "all") {
      renderSheet();
      scrollToCard(i, true);
      revealActiveCell(true);
      scheduleSave();
      return;
    }
    state.doubtOpen = {};
    renderQuestion();
    renderSheet();
    revealActiveCell(true);
    scheduleSave();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function updateCurrentCell() {
    [].forEach.call(document.querySelectorAll("#grid .cell"), function (c) {
      c.classList.toggle("current", Number(c.dataset.i) === state.idx);
    });
  }

  function renderSheet() {
    var qs = state.data.questions;
    var done = 0, unknown = 0, marked = 0;
    var html = qs.map(function (q, i) {
      var a = ans(q.id);
      var hasD = hasDoubt(q.id);
      var cls = ["cell"];
      if (a.unknown) { cls.push("unknown"); unknown++; done++; }
      else if (answered(a)) { cls.push("done"); done++; }
      if (a.marks.length) { cls.push("mark"); marked += a.marks.length; }
      if (hasD) cls.push("has-doubt");
      if (i === state.idx) cls.push("current");
      var tips = [];
      if (a.marks.length) tips.push("有存疑选项");
      if (hasD) tips.push("有疑问");
      var tip = "第 " + (i + 1) + " 题" + (tips.length ? "：" + tips.join("、") : "");
      return '<button class="' + cls.join(" ") + '" data-i="' + i + '" title="' + esc(tip) +
        '" aria-label="' + esc(tip) + '">' + (i + 1) + "</button>";
    }).join("");

    var grid = document.getElementById("grid");
    if (grid) grid.innerHTML = html;
    var prog = document.getElementById("progress");
    if (prog) prog.textContent = "已答 " + done + " / " + qs.length;
    var cnt = document.getElementById("sheetCount");
    if (cnt) cnt.textContent = done + "/" + qs.length + (marked ? " · 存疑 " + marked : "");
  }

  // ------------------------------------------------------------ 题目全览（答题卡展开）
  // 点「答题卡」把整张卷子连续铺开，右侧仍是同一张题号卡片；所有作答交互与逐题模式一致，
  // 滚轮连续上下滚动，题号卡片随滚动高亮当前题，点题号跳到对应题卡。

  function allCardHtml(q, i) {
    var a = ans(q.id), n = state.data.questions.length;
    var doubt = doubtText(q.id), doubtOpen = !!state.doubtOpen[q.id];
    var headMark = a.marks.length
      ? '<span class="sep">·</span><span style="color:var(--amber)">已标 ' + a.marks.length + " 个存疑选项</span>"
      : "";
    var body = "";
    if (q.type === "fill") {
      body = '<input class="field" data-qid="' + esc(q.id) + '" type="text" autocomplete="off" placeholder="填写答案" value="' + esc(a.text) + '">';
    } else if (q.type === "short") {
      body = '<textarea class="field" data-qid="' + esc(q.id) + '" placeholder="写下你的答案，交卷后由老师批改">' + esc(a.text) + "</textarea>";
    } else {
      body = '<div class="options">' + q.options.map(function (o) {
        var sel = a.picked.indexOf(o.key) >= 0;
        var mk = a.marks.indexOf(o.key) >= 0;
        return '<div class="opt' + (sel ? " selected" : "") + '" data-k="' + esc(o.key) + '">' +
          '<span class="dot' + (q.type === "multiple" ? " square" : "") + '"></span>' +
          (isLetter(o.key) ? '<span class="key">' + esc(o.key) + "</span>" : "") +
          '<span class="txt">' + esc(o.text) + "</span>" +
          '<button class="markbtn' + (mk ? " on" : "") + '" data-mark="' + esc(o.key) +
            '" title="标记这个选项没掌握（可与是否选中无关）">?</button>' +
        "</div>";
      }).join("") + "</div>";
    }
    return '<article class="qcard all-card" data-i="' + i + '" id="allq-' + i + '">' +
      '<div class="qhead">' +
        '<span class="no">第 ' + (i + 1) + " 题</span>" +
        '<span class="sep">/</span><span>' + esc(q.type_label) + "</span>" +
        '<span class="sep">·</span><span>' + q.score + " 分</span>" +
        headMark +
        '<span class="score">共 ' + n + " 题</span>" +
      "</div>" +
      '<div class="stem">' + esc(q.stem) + "</div>" +
      body +
      '<div class="qfoot">' +
        '<div class="foot-actions">' +
          '<button class="doubt-btn' + (doubt.trim() ? " has" : "") + '" type="button" ' +
            'data-doubt="' + esc(q.id) + '" data-i="' + i + '" aria-expanded="' + (doubtOpen ? "true" : "false") + '" ' +
            'title="' + (doubt.trim() ? "已有疑问" : "记录对这道题的疑问") + '">疑问</button>' +
          '<button class="unknown-btn' + (a.unknown ? " on" : "") + '" data-unknown="' + esc(q.id) + '" title="不会做：本题按 0 分计">' +
            "不会做" + (a.unknown ? " ✓" : "") + "</button>" +
        "</div>" +
      "</div>" +
      (doubtOpen
        ? '<div class="doubt-box">' +
            '<textarea class="doubt-input" data-doubt-input="' + esc(q.id) + '" maxlength="2000" ' +
              'aria-label="对本题的疑问" placeholder="这题哪里不明白？例如：C 和 D 的区别 / 为什么不是 B">' +
              esc(doubt) + "</textarea>" +
            '<div class="doubt-status" data-doubt-status="' + esc(q.id) + '">' +
              esc(doubtStatusLabel(q.id)) + "</div>" +
          "</div>"
        : "") +
    "</article>";
  }

  function renderAllQuestions() {
    var panel = document.getElementById("panel");
    if (!panel) return;
    panel.innerHTML = state.data.questions.map(allCardHtml).join("");
    renderMath(panel);
  }

  function refreshAllCard(i) {
    var old = document.getElementById("allq-" + i);
    if (!old || !old.parentNode) return;
    var tmp = document.createElement("div");
    tmp.innerHTML = allCardHtml(state.data.questions[i], i);
    var node = tmp.firstElementChild;
    old.parentNode.replaceChild(node, old);
    renderMath(node);
  }

  function onAllInput(e) {
    var t = e.target;
    if (!t || !t.classList) return;
    if (t.classList.contains("doubt-input")) {
      var dqid = t.getAttribute("data-doubt-input");
      if (!dqid) return;
      var dcard = t.closest(".all-card");
      if (dcard) state.idx = Number(dcard.dataset.i);
      onDoubtInput(dqid, t.value);
      return;
    }
    if (!t.classList.contains("field")) return;
    var qid = t.getAttribute("data-qid");
    if (!qid) return;
    var q = null;
    for (var i = 0; i < state.data.questions.length; i++) {
      if (state.data.questions[i].id === qid) { q = state.data.questions[i]; break; }
    }
    if (!q) return;
    var a = ans(qid);
    a.text = t.value;
    if (a.text.trim()) a.unknown = false;
    markTouched(qid);
    var card = t.closest(".all-card");
    if (card) {
      var ub = card.querySelector(".unknown-btn");
      if (ub) { ub.classList.toggle("on", a.unknown); ub.textContent = "不会做" + (a.unknown ? " ✓" : ""); }
      state.idx = Number(card.dataset.i);
    }
    renderSheet();
    scheduleSave();
  }

  function scrollToCard(i, smooth) {
    var el = document.getElementById("allq-" + i);
    if (!el) return;
    // 程序化滚动期间锁住「当前题」，避免滚动过程经过其他卡片时把高亮带偏
    state.scrollLockIdx = i;
    state.scrollLockUntil = Date.now() + (smooth ? 3000 : 400);
    var rect = el.getBoundingClientRect();
    var docTop = rect.top + (window.scrollY || window.pageYOffset || 0);
    var mid = window.innerHeight / 2;
    var topOffset = document.documentElement.classList.contains("compact") ? 68 : 76;
    var desiredTop = topOffset;
    // 卡片较短时若顶对齐，屏幕中线会落到下一张卡片上；改为让短卡片居中，
    // 保证按中线分割时当前题仍是刚跳到的这张
    if (desiredTop + rect.height + 14 <= mid) {
      desiredTop = Math.max(8, mid - rect.height / 2);
    }
    var max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    var target = Math.max(0, Math.min(max, docTop - desiredTop));
    window.scrollTo({ top: target, behavior: smooth ? "smooth" : "auto" });
  }

  // 逐题 <-> 全览 切换；当前题以全览模式下屏幕中线所在题卡为准
  function toggleMode() {
    if (!state.running || !state.data) return;
    if (state.mode === "all") syncCurrentFromScroll();
    setDrawer(false);
    state.mode = state.mode === "all" ? "single" : "all";
    state.doubtOpen = {};
    renderExam();
    if (state.mode === "single") window.scrollTo(0, 0);
  }

  // 滚动时按屏幕中线判断「当前题」：取起始线（卡片顶部）在屏幕中线及以上
  // 的最后一张题卡；中线落在两张卡片间的空隙时，自然归到上一张卡片。
  function syncCurrentFromScroll() {
    if (state.mode !== "all" || !state.running || !state.data) return;
    if (Date.now() < state.scrollLockUntil) {
      if (state.scrollLockIdx >= 0 && state.idx !== state.scrollLockIdx) {
        state.idx = state.scrollLockIdx;
        updateCurrentCell();
      }
      return;
    }
    var cards = document.querySelectorAll("#panel .all-card");
    if (!cards.length) return;
    var mid = window.innerHeight / 2;
    var cur = Number(cards[0].dataset.i);
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getBoundingClientRect().top <= mid) cur = Number(cards[i].dataset.i);
      else break;
    }
    if (cur !== state.idx) {
      state.idx = cur;
      updateCurrentCell();
      scheduleSave();
    }
  }

  var scrollRaf = false;
  window.addEventListener("scroll", function () {
    if (state.mode !== "all" || !state.running || scrollRaf) return;
    scrollRaf = true;
    requestAnimationFrame(function () { scrollRaf = false; syncCurrentFromScroll(); });
  }, { passive: true });
  // 平滑滚动结束后稍等一帧再解除锁定（避免尾随的 scroll 回调把当前题改判成页面底部最后一题）；
  // 用户自己滚轮 / 触摸 / 按住滚动条时立刻解除锁定，滚动高亮马上跟随。
  function cancelScrollLock() { state.scrollLockUntil = 0; }
  if ("onscrollend" in window) {
    window.addEventListener("scrollend", function () {
      setTimeout(function () { state.scrollLockUntil = 0; }, 80);
    });
  }
  window.addEventListener("wheel", cancelScrollLock, { passive: true });
  window.addEventListener("touchstart", cancelScrollLock, { passive: true });
  window.addEventListener("mousedown", cancelScrollLock, { passive: true });

  // ------------------------------------------------------------ 保存 / 交卷

  function scheduleSave(delay) {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(function () { save(false); }, delay == null ? 700 : delay);
  }

  function flushLocal() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ answers: state.answers, doubts: state.doubts, idx: state.idx }));
    } catch (e) { /* 忽略容量错误 */ }
  }

  async function save(silent) {
    if (!state.running) return;
    lastSave = Date.now();
    flushLocal();
    // 本次上报的改动集合，上报后立刻换新，请求期间新点的题不会被误清
    var sent = state.touched;
    state.touched = {};
    var sentKeys = touchedKeys(sent);
    var sentD = state.doubtTouched;
    state.doubtTouched = {};
    var sentDKeys = doubtKeys(sentD);
    try {
      var res = await fetch("/api/session/" + sid + "/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: state.answers, current: state.idx, touched: sentKeys,
          doubts: state.doubts, doubts_touched: sentDKeys })
      });
      if (!res.ok) throw new Error("save failed");
      // 服务端按题合并后返回全量，用它补齐另一台设备答过、本页还没有的题。
      // sent 里的题以本页为准，不回填，避免刚取消的选择又被糊上。
      var data = await res.json().catch(function () { return null; });
      if (data && data.answers) {
        var changed = mergeRemote(data.answers, sent);
        if (changed.length) refreshAfterRemote(changed);
      }
      if (data && data.doubts) {
        var dchanged = mergeRemoteDoubts(data.doubts, sentD);
        if (dchanged.length) refreshDoubtAfterRemote(dchanged);
      }
      Object.keys(sentD).forEach(function (qid) {
        if (state.doubtTouched[qid]) return;  // 请求期间又输入了新内容，状态仍交给下一笔保存
        if (!doubtText(qid).trim()) delete state.doubts[qid];
        state.doubtStatus[qid] = "saved";
        updateDoubtBtns(qid);
        updateDoubtStatusDom(qid);
      });
      if (sentDKeys.length) renderSheet();
      var el = document.getElementById("savestate");
      if (el) el.textContent = "已保存 " + new Date().toTimeString().slice(0, 5);
    } catch (e) {
      Object.keys(sent).forEach(function (qid) { state.touched[qid] = true; });  // 未确认，下次重试
      Object.keys(sentD).forEach(function (qid) {
        state.doubtTouched[qid] = true;
        state.doubtStatus[qid] = "error";
        updateDoubtStatusDom(qid);
      });
      if (!silent) toast("保存失败，答案已存在本地");
    }
  }

  // 切 App / 锁屏 / 关标签页时，700ms 防抖来不及跑；用 keepalive 请求把最后一笔立即送出去。
  function saveOnLeave() {
    if (!state.running) return;
    clearTimeout(state.saveTimer);
    flushLocal();
    var payload = JSON.stringify({
      answers: state.answers, current: state.idx, touched: touchedKeys(state.touched),
      doubts: state.doubts, doubts_touched: doubtKeys(state.doubtTouched)
    });
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/session/" + sid + "/save", new Blob([payload], { type: "application/json" }));
        return;
      }
    } catch (e) { /* 退回 fetch */
    }
    try {
      fetch("/api/session/" + sid + "/save", { method: "POST", keepalive: true,
        headers: { "Content-Type": "application/json" }, body: payload });
    } catch (e) { /* 忽略 */ }
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) saveOnLeave();
    else if (state.running) save(true);  // 回到页面立即同步一次
  });
  window.addEventListener("pagehide", saveOnLeave);
  window.addEventListener("beforeunload", saveOnLeave);

  function askSubmit() {
    var qs = state.data.questions;
    var done = 0, unknown = 0, marks = 0, pending = 0;
    qs.forEach(function (q) {
      var a = ans(q.id);
      if (a.unknown) { unknown++; done++; }
      else if (answered(a)) done++;
      marks += a.marks.length;
      if (q.type === "short" && answered(a)) pending++;
    });
    var left = qs.length - done;

    modalRoot.innerHTML =
      '<div class="overlay" id="overlay"><div class="modal">' +
        "<h2>确认交卷？</h2><p>交卷后不能再修改答案，简答题会留给老师批改。</p>" +
        '<div class="stat-row">' +
          "<div class=\"stat\"><b>" + done + "</b><span>已答</span></div>" +
          '<div class="stat' + (left ? " warn" : "") + '"><b>' + left + "</b><span>未答</span></div>" +
          "<div class=\"stat\"><b>" + marks + "</b><span>存疑选项</span></div>" +
        "</div>" +
        '<div class="actions">' +
          '<button class="btn ghost" id="cancelSubmit">再检查一下</button>' +
          '<button class="btn primary" id="doSubmit">确认交卷</button>' +
        "</div>" +
      "</div></div>";

    document.getElementById("cancelSubmit").onclick = function () { modalRoot.innerHTML = ""; };
    document.getElementById("doSubmit").onclick = function () { doSubmit(false); };
  }

  async function doSubmit(auto) {
    if (!state.running) return;
    state.running = false;
    clearTimeout(state.saveTimer);
    flushLocal();
    modalRoot.innerHTML = "";
    try {
      var res = await fetch("/api/session/" + sid + "/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: state.answers, touched: touchedKeys(state.touched),
          doubts: state.doubts, doubts_touched: doubtKeys(state.doubtTouched) })
      });
      if (!res.ok) throw new Error("submit failed");
      var data = await res.json();
      if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
      state.touched = {};
      state.doubtTouched = {};
      localStorage.removeItem(LS_KEY);
      showResult(data);
      if (auto) toast("时间到，已自动交卷");
    } catch (e) {
      state.running = true;
      toast("交卷失败，请再试一次");
    }
  }

  // ------------------------------------------------------------ 计时

  function startTimer() {
    if (!state.data.timed) return;  // 不限时：不启动倒计时，也不自动交卷
    function tick() {
      if (!state.data || !state.running) return;
      var el = document.getElementById("timer");
      if (!el) return;
      var left = state.data.deadline - Date.now() / 1000;
      if (left <= 0) {
        el.textContent = "00:00";
        doSubmit(true);
        return;
      }
      el.textContent = fmtClock(left);
      el.classList.toggle("warn", left <= 300);
      if (left <= 300 && !state.warned) {
        state.warned = true;
        toast("剩余不到 5 分钟");
      }
      setTimeout(tick, 500);
    }
    tick();
  }

  // ------------------------------------------------------------ 结果页

  async function loadResult() {
    try {
      var res = await fetch("/api/session/" + sid + "/result");
      if (!res.ok) throw new Error("no result");
      showResult(await res.json());
    } catch (e) {
      app.innerHTML = '<div class="loading">结果还没生成，请刷新重试。</div>';
    }
  }

  function showResult(r) {
    state.result = r;
    var pct = r.auto_total > 0 ? Math.round((r.score / r.auto_total) * 100) : 0;
    var weak = r.weak_options || [];

    app.innerHTML =
      '<header class="topbar">' +
        '<div class="brand"><span class="mark">绩</span><span class="ttl">' + esc(r.title) + "</span></div>" +
        '<div class="tools">' +
          '<span class="progress">用时 ' + fmtDuration(r.duration_seconds) + "</span>" +
          paletteBtnHtml() +
          drawerBtnHtml() +
        "</div>" +
      "</header>" +
      drawerMaskHtml() +
      '<div class="result">' +
        '<div class="result-main">' +
          '<div class="scorecard">' +
            '<div class="ring" style="--p:' + pct + '"><div class="inner"><div><b>' + r.score + "</b><br><small>/ " + r.auto_total + " 分</small></div></div></div>" +
            '<div class="headline">' +
              "<h2>交卷完成</h2>" +
              "<p>客观题得分率 " + pct + "%，全卷满分 " + r.total + " 分" +
                (r.pending_review.length ? "，另有 " + r.pending_review.length + " 道主观题待批改" : "") + "</p>" +
              '<div class="chips">' +
                '<span class="c g">答对 ' + r.correct + "</span>" +
                '<span class="c r">答错 ' + r.wrong + "</span>" +
                '<span class="c a">不会做 ' + r.unknown + "</span>" +
                '<span class="c a">存疑选项 ' + r.marked_option_count + "</span>" +
              "</div>" +
            "</div>" +
          "</div>" +
          (weak.length ? weakPanel(weak) : "") +
          '<div class="tabs" id="tabs">' +
            tab("all", "全部", r.items.length) +
            tab("wrong", "错题", r.wrong) +
            tab("mark", "有存疑", r.items.filter(function (i) { return i.marks.length; }).length) +
            tab("unknown", "不会做", r.unknown) +
            tab("doubt", "有疑问", r.items.filter(function (i) { return !!i.doubt; }).length) +
            tab("pending", "待批改", r.pending_review.length) +
          "</div>" +
          '<div id="qlist"></div>' +
        "</div>" +
        '<aside class="result-side">' + drawerHeadHtml(r.title) + jumpSheetHtml() + "</aside>" +
      "</div>";

    renderMath(app);

    document.getElementById("tabs").onclick = function (e) {
      var t = e.target.closest(".tab");
      if (t) applyFilter(t.dataset.f);
    };
    document.getElementById("jumpGrid").onclick = function (e) {
      var c = e.target.closest(".jcell");
      if (c) { setDrawer(false); jumpTo(Number(c.dataset.no)); }
    };
    renderJump(r);
    renderList();
    setDrawer(false);
  }

  function applyFilter(f) {
    state.filter = f;
    [].forEach.call(document.querySelectorAll(".tab"), function (x) {
      x.classList.toggle("on", x.dataset.f === f);
    });
    renderList();
  }

  function jumpSheetHtml() {
    return '<div class="sheet jump-sheet">' +
      '<h3>题号速览<span id="jumpCount"></span></h3>' +
      '<div class="sub">点击题号跳到该题（始终显示）</div>' +
      '<div class="jgrid" id="jumpGrid"></div>' +
      '<div class="legend jump-legend">' +
        '<span><i class="lg-bad"></i>答错/错选</span>' +
        '<span><i class="lg-warn"></i>存疑</span>' +
        '<span><i class="lg-ok"></i>答对</span>' +
        '<span><i class="lg-unk"></i>不会做</span>' +
        '<span><i class="lg-pending"></i>待批改</span>' +
        '<span><i class="lg-todo"></i>未答</span>' +
      "</div>" +
    "</div>";
  }

  // 颜色优先级：红(答错/错选/漏选) > 黄(存疑) > 绿(答对)
  function jumpClass(i) {
    if (i.unknown) return "j-unk";
    if (i.needs_review) return "j-pending";
    if (i.correct === false) return "j-bad";
    if (i.marks.length) return "j-warn";
    if (i.correct === true) return "j-ok";
    return "";
  }

  function renderJump(r) {
    var box = document.getElementById("jumpGrid");
    if (!box) return;
    box.innerHTML = r.items.map(function (i, idx) {
      var no = idx + 1;
      return '<button class="jcell ' + jumpClass(i) + '" data-no="' + no + '">' + no + "</button>";
    }).join("");
    var cnt = document.getElementById("jumpCount");
    if (cnt) cnt.textContent = "共 " + r.items.length + " 题";
  }

  function jumpTo(no) {
    var el = document.getElementById("qcard-" + no);
    if (!el) { applyFilter("all"); el = document.getElementById("qcard-" + no); }
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    [].forEach.call(document.querySelectorAll("#jumpGrid .jcell"), function (c) {
      c.classList.toggle("on", Number(c.dataset.no) === no);
    });
  }

  function tab(key, label, n) {
    return '<button class="tab' + (state.filter === key ? " on" : "") + '" data-f="' + key + '">' + label +
      (n ? " " + n : "") + "</button>";
  }

  function weakPanel(list) {
    return '<div class="weak"><h3>你标了存疑的选项（' + list.length + "）</h3>" +
      "<p>这些是自认没掌握的点，讲题时按这个顺序过。</p><ul>" +
      list.map(function (w) {
        return "<li><b>第" + w.no + "题 " + esc(w.key) + "</b><span>" + esc(cut(w.stem, 46)) +
          "</span><em>" + (w.picked ? "已选" : "未选") + "</em></li>";
      }).join("") + "</ul></div>";
  }

  function cut(s, n) {
    s = String(s || "").replace(/\s+/g, " ");
    return s.length > n ? s.slice(0, n) + "…" : s;
  }

  function renderList() {
    var r = state.result;
    var items = r.items.filter(function (i) {
      if (state.filter === "wrong") return i.correct === false && !i.unknown;
      if (state.filter === "mark") return i.marks.length > 0;
      if (state.filter === "unknown") return i.unknown;
      if (state.filter === "doubt") return !!i.doubt;
      if (state.filter === "pending") return i.needs_review;
      return true;
    });
    var box = document.getElementById("qlist");
    if (!items.length) {
      box.innerHTML = '<div class="loading">这个分类下没有题目。</div>';
      return;
    }
    box.innerHTML = items.map(function (i) {
      return qcard(i, r.items.indexOf(i) + 1);
    }).join("");
    renderMath(box);
  }

  function qcard(i, no) {
    var cls = "qcard ";
    if (i.unknown) cls += "unk";
    else if (i.needs_review) cls += "pending";
    else if (i.correct) cls += "ok";
    else cls += "bad";

    var verdict = i.unknown ? "不会做" : i.needs_review ? "待批改" : i.correct ? "答对" : "答错";

    var body = "";
    if (i.options.length) {
      var multi = i.type === "multiple";
      body = '<div class="options">' + i.options.map(function (o) {
        var right = i.answer.indexOf(o.key) >= 0;
        var mine = i.picked.indexOf(o.key) >= 0;
        var mk = i.marks.indexOf(o.key) >= 0;
        var wrongPick = mine && !right;            // 错选：选了非答案项
        var missed = right && !mine && multi;      // 漏选：多选里该选却没选

        // 行色优先级：红(错选/漏选) > 黄(存疑) > 绿(正确项)
        var tone = "";
        if (wrongPick || missed) tone = " o-red";
        else if (mk) tone = " o-amber";
        else if (right) tone = " o-green";

        // 标签：正确答案 与 你的选择 允许共存（正确且选中时两个都显示）
        var tags = [];
        if (right) tags.push('<span class="tag">正确答案</span>');
        if (mine) tags.push('<span class="tag ' + (right ? "blue" : "red") + '">你的选择' +
          (wrongPick ? "·错选" : "") + "</span>");
        if (missed) tags.push('<span class="tag red">漏选</span>');
        if (mk) tags.push('<span class="tag amber">存疑</span>');

        return '<div class="opt' + tone + '">' +
          '<span class="dot' + (i.type === "multiple" ? " square" : "") + (right || mine ? " filled" : "") + '"></span>' +
          (isLetter(o.key) ? '<span class="key">' + esc(o.key) + "</span>" : "") +
          '<span class="txt">' + esc(o.text) + "</span>" +
          (tags.length ? '<span class="tags">' + tags.join("") + "</span>" : "") +
        "</div>";
      }).join("") + "</div>";
    }

    var compare = "";
    if (i.type === "fill" || i.type === "short") {
      compare = '<div class="compare">你的答案：<b class="' + (i.correct ? "right" : "yours") + '">' +
        (esc(i.picked_text) || "（空）") + "</b><br>参考答案：<b class=\"right\">" + esc(i.answer_text) + "</b></div>";
    } else {
      compare = '<div class="compare">你的答案：<b class="' + (i.correct ? "right" : "yours") + '">' +
        (esc(i.picked_text) || "（空）") + '</b> ｜ 正确答案：<b class="right">' + esc(i.answer_text) + "</b>" +
        (i.marks.length ? " ｜ 存疑：" + esc(i.marks_text) : "") + "</div>";
    }

    return '<article id="qcard-' + no + '" class="' + cls + '">' +
      '<div class="qhead"><span class="no">第 ' + no + " 题</span><span class=\"sep\">/</span>" +
        "<span>" + esc(i.type_label) + '</span><span class="sep">·</span><span>' + i.score + " 分</span>" +
        '<span class="score" style="color:var(--ink-3)">' + verdict +
        (i.earned != null ? " · " + i.earned + " 分" : "") + "</span></div>" +
      '<div class="stem">' + esc(i.stem) + "</div>" +
      body + compare +
      (i.doubt ? '<div class="doubt-show"><b>我的疑问</b><span>' + esc(i.doubt) + "</span></div>" : "") +
      (i.explanation ? '<div class="explain"><b>解析</b><br>' + esc(i.explanation) + "</div>" : "") +
    "</article>";
  }

  // ------------------------------------------------------------ 键盘
  // 选择题：A–H / 1–8 直选；下一题：Enter / 空格 / → / ↓；上一题：← / ↑；
  // U 不会做；Alt+S 打开跳题对话框（1–N 题号，回车确认，Esc 取消）。

  function dialogOpen() { return modalRoot.childElementCount > 0; }
  function closeDialog() { modalRoot.innerHTML = ""; }

  function isTypingTarget(el) {
    if (!el) return false;
    var tag = (el.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
  }

  function openJumpDialog() {
    if (!state.running || !state.data) return;
    var n = state.data.questions.length;
    modalRoot.innerHTML =
      '<div class="overlay" id="overlay"><div class="modal jump-modal">' +
        "<h2>跳转到题目</h2>" +
        "<p>输入 1–" + n + " 之间的题号，回车确认，Esc 取消。</p>" +
        '<input class="field" id="jumpInput" type="text" inputmode="numeric" autocomplete="off" ' +
          'placeholder="例如 ' + (state.idx + 1) + '">' +
        '<div class="actions" style="margin-top:16px">' +
          '<button class="btn ghost" id="jumpCancel">取消</button>' +
          '<button class="btn primary" id="jumpGo">跳转</button>' +
        "</div>" +
      "</div></div>";

    var input = document.getElementById("jumpInput");
    function doJump() {
      var raw = String(input.value || "").trim().replace(/[^0-9]/g, "");
      var no = Number(raw);
      if (!raw || no < 1 || no > n) {
        toast("请输入 1–" + n + " 之间的题号");
        input.select();
        return;
      }
      closeDialog();
      go(no - 1);
    }
    input.onkeydown = function (e) {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); doJump(); }
      else if (e.key === "Escape") { e.preventDefault(); closeDialog(); }
    };
    document.getElementById("jumpCancel").onclick = closeDialog;
    document.getElementById("jumpGo").onclick = doJump;
    document.getElementById("overlay").onclick = function (e) {
      if (e.target.id === "overlay") closeDialog();
    };
    input.focus();
    input.select();
  }

  document.addEventListener("keydown", function (e) {
    if (!state.running || !state.data) return;

    // Alt+S：跳题对话框。在填空/简答输入框里也响应；已有弹层（交卷确认 / 跳题）时不重复打开
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === "KeyS" || String(e.key).toLowerCase() === "s")) {
      e.preventDefault();
      if (!dialogOpen()) openJumpDialog();
      return;
    }

    // 弹层打开时，只响应 Esc 关闭，不把按键透传到后面的答题页
    if (dialogOpen()) {
      if (e.key === "Escape") { e.preventDefault(); closeDialog(); }
      return;
    }

    // 正在输入框 / 文本域里打字：不拦截（数字、字母、空格都要正常输入）
    if (isTypingTarget(e.target)) return;
    // 浏览器组合键（复制、全选等）不拦截
    if (e.ctrlKey || e.metaKey) return;

    var q = curQ(), a = ans(q.id);

    if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); return go(state.idx - 1); }
    if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      return go(state.idx + 1);
    }
    if (e.key === "u" || e.key === "U") { e.preventDefault(); return toggleUnknown(a); }

    // 填空 / 简答没有选项，跳过字母数字直选
    if (q.type === "fill" || q.type === "short") return;

    // 数字 1–8：按选项顺序（判断题的 对/错 也按顺序映射）
    if (/^[1-8]$/.test(e.key)) {
      var i = Number(e.key) - 1;
      if (i < q.options.length) { e.preventDefault(); pick(a, q, q.options[i].key); }
      return;
    }

    // 字母 A–H：按选项 key 匹配（A–E 即对应 1–5；与选项顺序无关，乱序 key 也正确）
    if (e.key && e.key.length === 1) {
      var up = e.key.toUpperCase();
      if (/^[A-H]$/.test(up)) {
        var opt = null;
        for (var k = 0; k < q.options.length; k++) {
          if (String(q.options[k].key).toUpperCase() === up) { opt = q.options[k]; break; }
        }
        if (opt) { e.preventDefault(); pick(a, q, opt.key); }
      }
    }
  });

  // 全部用事件委托：顶栏/抽屉重建后仍有效（只做 UI 开关，不触碰作答逻辑）
  document.addEventListener("click", function (e) {
    if (!e.target.closest) return;
    if (e.target.closest("[data-drawer-toggle]")) {
      setDrawer(!document.documentElement.classList.contains("drawer-open"));
      return;
    }
    if (e.target.closest("[data-drawer-close]")) { setDrawer(false); return; }
  });

  init();
})();
