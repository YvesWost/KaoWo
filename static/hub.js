/* KaoWo 首页（题库总览）与考场列表共享逻辑。
 * 页面由 <html data-page="home|sessions"> 区分；主题完全交给 theme.js，
 * 手机 / 电脑判别与 app.js 同一组媒体查询，窄屏加 .compact 行变卡片。
 * 数据只读 /api/banks 与 /api/sessions（含 usable / question_count / answered / score），
 * 不探测 /api/session/<sid>，避免浏览列表触发限时到点补交。 */
(function () {
  "use strict";

  var PAGE = document.documentElement.dataset.page || "home";
  var SESSION_LIMIT = 500;

  // ------------------------------------------------------------ 窄屏判别（与 app.js 一致）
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

  // ------------------------------------------------------------ 工具
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function $(id) { return document.getElementById(id); }
  function fmtTime(ts) {
    if (!ts) return "—";
    var d = new Date(ts * 1000);
    function p(n) { return String(n).padStart(2, "0"); }
    return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    function p(n) { return String(n).padStart(2, "0"); }
    return (h > 0 ? h + ":" : "") + p(m) + ":" + p(s);
  }
  function fmtScore(v) {
    if (v == null) return "—";
    return (Math.round(v * 10) / 10).toString();
  }
  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(url + " → HTTP " + r.status);
      return r.json();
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

  // ------------------------------------------------------------ 状态
  var state = {
    banks: [], sessions: [], loaded: false, error: "",
    q: "", subject: "all", status: "all", group: false,
    expanded: {}, updatedAt: 0
  };

  function bankMap() {
    var m = {};
    state.banks.forEach(function (b) { m[b.id] = b; });
    return m;
  }
  function sessionsByBank() {
    var m = {};
    state.sessions.forEach(function (s) {
      var key = s.bank_src || "";
      (m[key] = m[key] || []).push(s);
    });
    return m;
  }
  function matchQ(text) {
    if (!state.q) return true;
    return String(text || "").toLowerCase().indexOf(state.q.toLowerCase()) >= 0;
  }

  // ------------------------------------------------------------ 会话行（两页共用）
  function sessRow(s) {
    var usable = s.usable !== false;
    var running = s.status === "running";
    var badge = usable
      ? (running ? '<span class="badge running">进行中</span>' : '<span class="badge done">已交卷</span>')
      : '<span class="badge broken" title="banks/ 里的试卷快照已删，无法打开">快照已删</span>';

    var qc = s.question_count || 0;
    var done = s.answered || 0;
    var pct = qc > 0 ? Math.min(100, Math.round(done / qc * 100)) : 0;
    var progress = '<div>' + done + (qc ? " / " + qc : " 题") + "</div>" +
      (qc ? '<div class="pbar' + (pct >= 100 ? " full" : "") + '"><i style="width:' + pct + '%"></i></div>' : "");

    var score = "—";
    if (!running && s.score != null) {
      score = '<span class="score-val">' + fmtScore(s.score) + "</span>" +
        (s.auto_total != null ? ' <span class="score-total">/ ' + fmtScore(s.auto_total) + "</span>" : "");
    }

    var timeLine2;
    if (s.minutes) {
      timeLine2 = "限时 " + s.minutes + " 分";
      if (running && s.deadline) {
        var remain = s.deadline - Date.now() / 1000;
        timeLine2 += remain > 0
          ? ' · <span class="' + (remain < 300 ? "warn" : "") + '">剩 ' + fmtClock(remain) + "</span>"
          : ' · <span class="warn">已到点</span>';
      }
    } else {
      timeLine2 = "不限时";
    }

    var statusText = running ? "进行中" : "已交卷";
    var sub = '<span class="mono">' + esc(s.id) + "</span>" +
      (s.bank_src ? " · " + esc(s.bank_src) : "") +
      (usable ? "" : " · " + statusText);

    var act = usable
      ? '<a class="btn primary sm" href="/exam/' + encodeURIComponent(s.id) + '">进入</a>'
      : '<span class="none">不可用</span>';

    return '<div class="lrow srow">' +
      '<div class="c-status">' + badge + "</div>" +
      '<div class="c-title"><div class="t1">' + esc(s.title || s.id) + '</div><div class="t2">' + sub + "</div></div>" +
      '<div class="c-num">' + progress + "</div>" +
      '<div class="c-score">' + score + "</div>" +
      '<div class="c-time">' + fmtTime(s.started) + "<br>" + timeLine2 + "</div>" +
      '<div class="c-act">' + act + "</div>" +
      "</div>";
  }
  function sessHead() {
    return '<div class="lhead shead"><div>状态</div><div>考场</div><div style="text-align:right">已答</div>' +
      '<div style="text-align:right">得分</div><div>开始 · 限时</div><div></div></div>';
  }

  // ------------------------------------------------------------ 首页渲染
  function subjectOf(id) { return String(id || "").split("-")[0] || "其他"; }

  function renderHomeChips() {
    var counts = {};
    state.banks.forEach(function (b) {
      var s = subjectOf(b.id);
      counts[s] = (counts[s] || 0) + 1;
    });
    var html = '<button class="chip' + (state.subject === "all" ? " on" : "") + '" data-subject="all">全部<span class="n">' +
      state.banks.length + "</span></button>";
    Object.keys(counts).sort().forEach(function (s) {
      html += '<button class="chip' + (state.subject === s ? " on" : "") + '" data-subject="' + esc(s) + '">' +
        esc(s) + '<span class="n">' + counts[s] + "</span></button>";
    });
    $("subjects").innerHTML = html;
  }

  function renderHome() {
    renderHomeChips();
    var byBank = sessionsByBank();
    var known = bankMap();
    var rows = state.banks.filter(function (b) {
      if (state.subject !== "all" && subjectOf(b.id) !== state.subject) return false;
      return matchQ(b.title) || matchQ(b.id);
    });

    var html = '<div class="lhead bhead"><div>题库</div><div style="text-align:right">题量</div>' +
      '<div style="text-align:right">总分</div><div>题型</div><div>考场</div><div></div></div>';

    if (!rows.length) {
      html += '<div class="empty-tip">' + (state.banks.length ? "没有匹配的题库" : "banks/ 里还没有题库") + "</div>";
    }
    rows.forEach(function (b) {
      var sess = byBank[b.id] || [];
      var running = sess.filter(function (s) { return s.status === "running" && s.usable !== false; });
      var types = Object.keys(b.types || {}).map(function (k) {
        return ({ single: "单选", multiple: "多选", judge: "判断", fill: "填空", short: "简答" }[k] || k) + (b.types[k] || 0);
      }).join("、");

      var sessCell = "";
      if (running.length) {
        sessCell = '<a class="badge running" style="text-decoration:none" href="/exam/' + encodeURIComponent(running[0].id) +
          '" title="继续这场未交卷的考试">进行中 ' + running.length + "</a>";
      }
      sessCell += sess.length ? '<span>共 ' + sess.length + " 场</span>" : "<span>暂无考场</span>";

      var open = !!state.expanded[b.id];
      // 背题只在点「启动背题」后才创建 data/recite/<题库>.json，已启动的才能直接进入
      var reciteAct = b.recite
        ? '<a class="btn sm" href="/recite?bank=' + encodeURIComponent(b.id) + '">背题</a>'
        : '<button class="btn sm" data-recite-start="' + esc(b.id) + '">启动背题</button>';
      var act = reciteAct +
        (sess.length ? '<button class="btn sm" data-expand="' + esc(b.id) + '">考场 ' + (open ? "▴" : "▾") + "</button>" : "");

      var t2 = b.title && b.title !== b.id ? '<div class="t2">' + esc(b.id) + "</div>" : "";
      html += '<div class="lrow brow">' +
        '<div class="c-title"><div class="t1" data-fill="' + esc(b.id) + '" title="点击填入上方开考表单">' + esc(b.title || b.id) + "</div>" + t2 + "</div>" +
        '<div class="c-num">' + (b.count || 0) + " 题</div>" +
        '<div class="c-score">' + fmtScore(b.total_score) + " 分</div>" +
        '<div class="c-types" title="' + esc(types) + '">' + esc(types) + "</div>" +
        '<div class="c-sess">' + sessCell + "</div>" +
        '<div class="c-act">' + act + "</div>" +
        "</div>";

      if (open) {
        html += '<div class="sublist">' +
          (sess.length ? sess.map(sessRow).join("") : '<div class="empty">暂无考场</div>') +
          "</div>";
      }
    });

    // 来源题库已被删除的考场：仍然列出来，快照还在就还能进
    var orphans = state.sessions.filter(function (s) { return s.bank_src && !known[s.bank_src]; });
    if (orphans.length && state.subject === "all" && !state.q) {
      html += '<div class="ghead">来源题库已删除的考场<span class="n">' + orphans.length + " 场</span></div>" +
        orphans.map(sessRow).join("");
    }

    $("list").innerHTML = html;
    $("bank-count").textContent = "共 " + state.banks.length + " 个题库 · " + state.sessions.length + " 场考试";
    var dl = $("banklist");
    if (dl) {
      dl.innerHTML = state.banks.map(function (b) { return '<option value="' + esc(b.id) + '">'; }).join("");
    }
  }

  // ------------------------------------------------------------ 考场列表渲染
  function renderSessionChips() {
    var running = 0, done = 0, broken = 0;
    state.sessions.forEach(function (s) {
      if (s.usable === false) broken++;
      else if (s.status === "running") running++;
      else done++;
    });
    function chip(key, label, n) {
      return '<button class="chip' + (state.status === key ? " on" : "") + '" data-status="' + key + '">' +
        label + '<span class="n">' + n + "</span></button>";
    }
    $("status-chips").innerHTML =
      chip("all", "全部", state.sessions.length) +
      chip("running", "进行中", running) +
      chip("submitted", "已交卷", done) +
      chip("broken", "打不开", broken);
    var g = $("group-btn");
    if (g) g.classList.toggle("primary", state.group);
  }

  function renderSessions() {
    renderSessionChips();
    var known = bankMap();
    var rows = state.sessions.filter(function (s) {
      if (state.status === "running" && !(s.status === "running" && s.usable !== false)) return false;
      if (state.status === "submitted" && !(s.status !== "running" && s.usable !== false)) return false;
      if (state.status === "broken" && s.usable !== false) return false;
      return matchQ(s.title) || matchQ(s.id) || matchQ(s.bank_src);
    });

    var html = "";
    if (!rows.length) {
      html = '<div class="empty-tip">' + (state.sessions.length ? "没有匹配的考场" : "还没有考场，去首页按题库开一场") + "</div>";
    } else if (state.group) {
      var groups = {};
      rows.forEach(function (s) {
        var key = s.bank_src || "（未知题库）";
        (groups[key] = groups[key] || []).push(s);
      });
      Object.keys(groups).sort().forEach(function (key) {
        var list = groups[key];
        var bank = known[key];
        var running = list.filter(function (s) { return s.status === "running" && s.usable !== false; }).length;
        html += '<div class="ghead">' + esc(bank ? (bank.title || bank.id) : key) +
          '<span class="n">' + list.length + " 场</span>" +
          (running ? '<span class="badge running">进行中 ' + running + "</span>" : "") +
          "</div>" + list.map(sessRow).join("");
      });
    } else {
      html = sessHead() + rows.map(sessRow).join("");
    }

    $("list").innerHTML = html;
    $("sess-count").textContent = "共 " + state.sessions.length + " 场";
  }

  function render() {
    if (state.error && !state.loaded) {
      $("list").innerHTML = '<div class="err-tip">加载失败：' + esc(state.error) + "，请确认服务在运行后点「刷新」。</div>";
      return;
    }
    if (PAGE === "home") renderHome();
    else renderSessions();
    var u = $("updated");
    if (u) {
      u.textContent = state.updatedAt
        ? "更新于 " + fmtTime(state.updatedAt).slice(6) + ":" + String(new Date(state.updatedAt * 1000).getSeconds()).padStart(2, "0")
        : "";
    }
  }

  // ------------------------------------------------------------ 数据
  function refresh() {
    var btn = $("refresh");
    if (btn) btn.disabled = true;
    Promise.all([getJSON("/api/banks"), getJSON("/api/sessions?limit=" + SESSION_LIMIT)])
      .then(function (rs) {
        state.banks = rs[0].banks || [];
        state.sessions = rs[1].sessions || [];
        state.loaded = true;
        state.error = "";
        state.updatedAt = Date.now() / 1000;
      })
      .catch(function (e) { state.error = String(e && e.message || e); })
      .then(function () {
        if (btn) btn.disabled = false;
        render();
      });
  }

  // ------------------------------------------------------------ 事件
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t.closest) return;
    var fill = t.closest("[data-fill]");
    if (fill) {
      var input = document.querySelector('.take-form input[name="bank"]');
      if (input) {
        input.value = fill.getAttribute("data-fill");
        input.closest(".take-form").scrollIntoView({ behavior: "smooth", block: "center" });
        input.focus();
      }
      return;
    }
    var ex = t.closest("[data-expand]");
    if (ex) {
      var id = ex.getAttribute("data-expand");
      state.expanded[id] = !state.expanded[id];
      render();
      return;
    }
    var rstart = t.closest("[data-recite-start]");
    if (rstart) {
      if (rstart.disabled) return;
      var rid = rstart.getAttribute("data-recite-start");
      rstart.disabled = true;
      rstart.textContent = "启动中…";
      postJSON("/api/recite/bank/" + encodeURIComponent(rid) + "/start", {})
        .then(function () {
          location.href = "/recite?bank=" + encodeURIComponent(rid);
        })
        .catch(function (e) {
          rstart.disabled = false;
          rstart.textContent = "启动背题";
          alert("启动背题失败：" + (e && e.message || e));
        });
      return;
    }
    var sub = t.closest("[data-subject]");
    if (sub) { state.subject = sub.getAttribute("data-subject"); render(); return; }
    var st = t.closest("[data-status]");
    if (st) { state.status = st.getAttribute("data-status"); render(); return; }
    if (t.closest("#group-btn")) { state.group = !state.group; render(); return; }
    if (t.closest("#refresh")) { refresh(); return; }
  });
  var q = $("q");
  if (q) q.addEventListener("input", function () { state.q = q.value.trim(); render(); });

  // 定时刷新 + 切回页面立即刷新（限时场次的剩余时间也随之更新）
  setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });
  window.addEventListener("focus", refresh);

  refresh();
})();