/* 快乐8 App · 四模块业务逻辑
 * 数据源：腾讯云函数 kl8-live（实时）→ ./data.json（同源）→ KL8_FALLBACK（离线兜底）
 * 所有统计/推荐均为历史统计参考或纯随机，不构成购彩建议
 */
(function () {
  "use strict";

  // 部署云函数 kl8_live.py 后，把函数 URL 填在这里（与双色球 SCF_URL 同一机制）
  // 须开「函数 URL」+ 公网访问 + CORS：Allow-Origin=*、Allow-Methods=GET、Allow-Headers/Expose-Headers=Content-Type
  var KL8_LIVE_URL = window.KL8_LIVE_URL || "https://1471078300-e6mpy5zo1j.ap-guangzhou.tencentscf.com";
  var STORAGE_SEEN = "kl8_app_seen_version";
  var DISCLAIMER = "历史统计仅供参考，不构成购彩建议";
  var UPDATE_POLL_MS = 60 * 1000;

  var remoteVersion = "";
  var updating = false;

  var state = {
    data: [],
    source: "",
    tab: 0,
    play: 5,          // 选一 ~ 选十
    mode: "single",   // single | multi | dan
    danSlot: "dan",   // 胆拖模式下的当前选号槽
    picked: [],       // 单式/复式已选号码
    dans: [],         // 胆码
    tuos: [],         // 拖码
    hotSet: [],       // 近30期热号 top10
    coldSet: [],      // 近30期冷号 bottom10
    freq: [],         // 近30期各号出现次数（按号码索引）
    histLimit: 3,
    histRange: 30,
    histQuery: ""
  };

  var $ = function (id) { return document.getElementById(id); };
  var pad2 = function (n) { return String(n).padStart(2, "0"); };

  function toast(msg) {
    var el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove("show"); }, 2200);
  }

  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function comb(n, k) {
    if (k < 0 || k > n) return 0;
    if (k > n - k) k = n - k;
    var r = 1;
    for (var i = 1; i <= k; i++) {
      r = r * (n - k + i) / i;
      if (r > 1e9) return 1e9; // 上限保护
    }
    return Math.round(r);
  }

  function moneyStr(sales) {
    var n = Number(sales || 0);
    if (!n) return "--";
    if (n >= 1e8) return (n / 1e8).toFixed(2) + " 亿元";
    return (n / 1e4).toFixed(0) + " 万元";
  }

  var CN_NUM = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  function playName() { return "选" + (CN_NUM[state.play] || state.play); }
  function modeName() {
    return state.mode === "single" ? "单式" : state.mode === "multi" ? "复式" : "胆拖";
  }
  function activeBalls() {
    if (state.mode === "dan") return state.dans.concat(state.tuos);
    return state.picked;
  }
  function clearSelection() {
    state.picked = []; state.dans = []; state.tuos = [];
  }

  function calcBets() {
    if (state.mode === "single") {
      return state.picked.length === state.play ? 1 : 0;
    }
    if (state.mode === "multi") {
      return state.picked.length >= state.play ? comb(state.picked.length, state.play) : 0;
    }
    var d = state.dans.length, t = state.tuos.length;
    if (d < 1 || d >= state.play || t < state.play - d) return 0;
    return comb(t, state.play - d);
  }

  // ===== 数据加载 =====
  async function fetchWithTimeout(url, ms) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms || 4000);
    try {
      var r = await fetch(url, { cache: "no-store", signal: ctrl.signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } finally { clearTimeout(timer); }
  }

  function isValidData(d) {
    return Array.isArray(d) && d.length > 0 && Array.isArray(d[0].nums) && d[0].nums.length === 20;
  }

  var SOURCE_LABEL = { live: "实时（中彩网云端直连）", data: "同源 data.json（自动同步）", offline: "离线内置快照" };

  async function loadData(silent) {
    var els = [$("data-updated"), $("data-updated-2")];
    els.forEach(function (el) { if (el) el.textContent = "刷新中…"; });
    var list = null, source = "";
    if (KL8_LIVE_URL) {
      try {
        var remote = await fetchWithTimeout(KL8_LIVE_URL, 9000);
        if (isValidData(remote)) { list = remote; source = "live"; }
      } catch (e) { /* 回退 */ }
    }
    if (!list) {
      try {
        var local = await fetchWithTimeout("./data.json?t=" + Date.now(), 4000);
        if (isValidData(local)) { list = local; source = "data"; }
      } catch (e) { /* 回退 */ }
    }
    if (!list) {
      list = window.KL8_FALLBACK || [];
      source = "offline";
    }
    if (!list.length) { updateFooter(); toast("暂无开奖数据"); return; }
    state.data = list;
    state.source = source;
    computeStats();
    renderAll();
    updateFooter();
    if (!silent) toast("已刷新开奖数据（" + SOURCE_LABEL[source] + "）");
  }

  function updateFooter() {
    var d = state.data[0];
    var tag = SOURCE_LABEL[state.source] || SOURCE_LABEL.offline;
    var txt = d ? "数据更新至 " + d.date + " · " + tag + "（最近" + state.data.length + "期）· 点此刷新" : "数据加载中…";
    ["data-updated", "data-updated-2"].forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = txt;
    });
  }

  // ===== 统计（近30期） =====
  function computeStats() {
    var recent = state.data.slice(0, 30);
    var freq = new Array(81).fill(0);
    recent.forEach(function (item) {
      item.nums.forEach(function (n) { freq[Number(n)]++; });
    });
    var all = [];
    for (var i = 1; i <= 80; i++) all.push({ n: i, c: freq[i] });
    var byFreq = all.slice().sort(function (a, b) { return b.c - a.c || a.n - b.n; });
    state.hotSet = byFreq.slice(0, 10).map(function (x) { return pad2(x.n); });
    state.coldSet = byFreq.slice(-10).map(function (x) { return pad2(x.n); });
    state.freq = freq;

    // 最长遗漏：从最新一期往前回溯，计算每个号码距最近一次开出的间隔
    var lastSeen = {}, maxGap = 0, maxNum = 0;
    for (var idx = 0; idx < state.data.length; idx++) {
      var nums = state.data[idx].nums;
      for (var k = 1; k <= 80; k++) {
        if (nums.indexOf(pad2(k)) >= 0) {
          if (lastSeen[k] === undefined) lastSeen[k] = idx;
          var gap = idx - lastSeen[k];
          if (gap > maxGap) { maxGap = gap; maxNum = k; }
          lastSeen[k] = idx;
        }
      }
    }
    state.stats = {
      top: byFreq[0],
      maxGap: maxGap,
      maxNum: maxNum,
      recent: recent,
      byFreq: byFreq
    };
  }

  // 金色 = 该期20个开奖号中，近30期出现频率最高的5个（快乐8无特别号）
  // 按号码频率而非固定位置判定，今日开奖与往期开奖共用同一函数
  function goldSetOf(d) {
    var freq = state.freq || [];
    return d.nums.slice().sort(function (a, b) {
      return (freq[Number(b)] || 0) - (freq[Number(a)] || 0) || d.nums.indexOf(a) - d.nums.indexOf(b);
    }).slice(0, 5);
  }

  // ===== 01 今日开奖 =====
  function renderToday() {
    var d = state.data[0];
    if (!d) return;
    $("today-issue").textContent = "第 " + d.code + " 期";
    $("today-date").textContent = d.date + "（周" + (d.week || "--") + "）";
    var grid = $("today-balls");
    grid.innerHTML = "";
    var gold = goldSetOf(d);
    d.nums.forEach(function (n, i) {
      var b = document.createElement("div");
      b.className = "ball ball-pop" + (gold.indexOf(n) >= 0 ? " gold" : "");
      b.style.animationDelay = (i * 0.025) + "s";
      b.textContent = n;
      grid.appendChild(b);
    });
    var picked = activeBalls().length;
    $("my-pick-count").textContent = picked ? picked + " 个号码" : "未选号";
    $("my-pick-mode").textContent = picked ? playName() + " · " + modeName() : "去选号页开始";
    var hint = $("gold-hint");
    if (hint) hint.textContent = "金色 = 本期20个号中近30期频率最高的5个：" + gold.join(" ");
    var hintHist = $("gold-hint-hist");
    if (hintHist) hintHist.textContent = "金色 = 每期20个号中近30期频率最高的5个（位置随频率变化）";
  }

  function tickCountdown() {
    var now = new Date();
    var target = new Date(now);
    target.setHours(21, 30, 0, 0);
    var tomorrow = now >= target;
    if (tomorrow) target.setDate(target.getDate() + 1);
    var diff = Math.max(0, Math.floor((target - now) / 1000));
    var h = pad2(Math.floor(diff / 3600));
    var m = pad2(Math.floor((diff % 3600) / 60));
    var s = pad2(diff % 60);
    var el = $("countdown");
    if (el) el.textContent = h + ":" + m + ":" + s;
    var note = $("countdown-note");
    if (note) note.textContent = tomorrow ? "明晚 21:30" : "今晚 21:30";
  }

  // ===== 02 智能选号 =====
  function renderPlaySeg() {
    var seg = $("play-seg");
    seg.innerHTML = "";
    for (var p = 1; p <= 10; p++) {
      (function (n) {
        var b = document.createElement("button");
        b.className = "seg-item" + (state.play === n ? " active" : "");
        b.textContent = "选" + CN_NUM[n];
        b.onclick = function () {
          state.play = n;
          clearSelection();
          renderPicker();
        };
        seg.appendChild(b);
      })(p);
    }
    var active = seg.querySelector(".active");
    if (active) seg.scrollLeft = active.offsetLeft - (seg.clientWidth - active.offsetWidth) / 2;
  }

  function renderPicker() {
    renderPlaySeg();
    var modeBtns = $("mode-row").querySelectorAll(".mode-btn");
    for (var i = 0; i < modeBtns.length; i++) {
      modeBtns[i].classList.toggle("active", modeBtns[i].dataset.mode === state.mode);
    }
    $("dan-wrap").classList.toggle("show", state.mode === "dan");
    var danBtn = $("dan-slot-dan"), tuoBtn = $("dan-slot-tuo");
    danBtn.classList.toggle("active", state.danSlot === "dan");
    tuoBtn.classList.toggle("active", state.danSlot === "tuo");

    // 已选号码展示
    var box = $("sel-balls");
    box.innerHTML = "";
    var dans = state.mode === "dan" ? state.dans : [];
    var others = state.mode === "dan" ? state.tuos : state.picked;
    if (!dans.length && !others.length) {
      var empty = document.createElement("span");
      empty.className = "sel-empty";
      empty.textContent = "点击下方号码开始选号";
      box.appendChild(empty);
    } else {
      dans.forEach(function (n) {
        var b = document.createElement("span");
        b.className = "sel-ball";
        b.textContent = n;
        box.appendChild(b);
      });
      others.forEach(function (n) {
        var b = document.createElement("span");
        b.className = "sel-ball" + (state.mode === "dan" ? " tuo" : "");
        b.textContent = n;
        box.appendChild(b);
      });
    }
    var total = activeBalls().length;
    var limitTxt = state.mode === "single" ? total + " / " + state.play : total + " 个已选";
    $("sel-count").textContent = limitTxt + (total ? " · 清空" : "");

    // 80 号码矩阵（8 行 × 10 列）
    var matrix = $("matrix");
    matrix.innerHTML = "";
    var pickedSet = state.mode === "dan" ? state.dans : state.picked;
    var tuoSet = state.mode === "dan" ? state.tuos : [];
    var hot = state.hotSet || [];
    for (var n = 1; n <= 80; n++) {
      (function (num) {
        var s = pad2(num);
        var isDan = pickedSet.indexOf(s) >= 0;
        var isTuo = tuoSet.indexOf(s) >= 0;
        var isHot = hot.indexOf(s) >= 0;
        var b = document.createElement("button");
        b.className = "num-cell" + (isHot ? " hot" : "") +
          (isDan ? " picked" + (state.mode === "dan" ? " dan" : "") : "") +
          (isTuo ? " picked tuo" : "");
        b.textContent = s;
        b.onclick = function () { toggleNumber(s); };
        matrix.appendChild(b);
      })(n);
    }
    var bets = calcBets();
    $("act-price").textContent = bets ? bets + " 注 · ¥" + (bets * 2) : "0 注 · ¥0";
    $("act-sub").textContent = playName() + " · " + modeName();
  }

  function toggleNumber(s) {
    if (state.mode === "dan") {
      var arr = state.danSlot === "dan" ? state.dans : state.tuos;
      var other = state.danSlot === "dan" ? state.tuos : state.dans;
      var oi = other.indexOf(s);
      if (oi >= 0) other.splice(oi, 1);
      var i = arr.indexOf(s);
      if (i >= 0) arr.splice(i, 1);
      else arr.push(s);
      if (state.mode === "dan" && state.danSlot === "dan" && state.dans.length > state.play - 1) {
        state.dans.pop();
        toast("胆码最多 " + (state.play - 1) + " 个");
      }
    } else {
      var idx = state.picked.indexOf(s);
      if (idx >= 0) state.picked.splice(idx, 1);
      else {
        if (state.mode === "single" && state.picked.length >= state.play) {
          toast("单式最多选 " + state.play + " 个号，请先取消一个");
          return;
        }
        state.picked.push(s);
      }
    }
    renderPicker();
    renderToday();
  }

  function quickPick(silent) {
    clearSelection();
    var pool = shuffle(Array.from({ length: 80 }, function (_, i) { return pad2(i + 1); }));
    // 单式 1 注；复式与胆拖多给 2 个号，形成真正的多注组合
    var total = state.mode === "single" ? state.play : state.play + 2;
    if (state.mode === "dan") {
      var dCount = Math.min(state.play - 1, Math.max(1, Math.floor(state.play / 2)));
      state.dans = pool.slice(0, dCount);
      state.tuos = pool.slice(dCount, total);
    } else {
      state.picked = pool.slice(0, total);
    }
    renderPicker();
    renderToday();
    if (!silent) toast("已机选 " + playName() + " · " + modeName() + "（" + calcBets() + " 注）");
  }

  function showResult() {
    var bets = calcBets();
    if (!bets) {
      toast(state.mode === "dan" ? "请先选胆码和拖码" : "请先选够号码");
      return;
    }
    var picks;
    if (state.mode === "dan") {
      // 胆拖每注必须包含全部胆码，仅从拖码中随机补足
      picks = state.dans.concat(shuffle(state.tuos).slice(0, state.play - state.dans.length)).sort();
    } else {
      picks = shuffle(activeBalls()).slice(0, state.play).sort();
    }
    $("result-title").textContent = playName() + " · 纯随机推荐";
    $("result-sub").textContent = state.mode === "dan"
      ? "包含全部胆码，从拖码中随机补足 1 注"
      : "从所选号码中随机组合生成 1 注";
    var box = $("result-balls");
    box.innerHTML = "";
    picks.forEach(function (n) {
      var b = document.createElement("span");
      b.className = "result-ball";
      b.textContent = n;
      box.appendChild(b);
    });
    $("result-note").textContent =
      "共 " + bets + " 注 / ¥" + (bets * 2) + "。" + DISCLAIMER + "，请理性对待。";
    $("result-mask").classList.add("show");
  }

  // ===== 03 走势分析 =====
  function renderTrend() {
    var st = state.stats;
    if (!st) return;
    $("kpi-top").textContent = pad2(st.top.n);
    $("kpi-gap").textContent = st.maxGap + " 期";
    $("kpi-avg").textContent = "20 个";
    $("kpi-gap-name").textContent = "最长遗漏 · " + pad2(st.maxNum);

    function fillMiniRow(id, label, cls, nums) {
      var row = $(id);
      row.innerHTML = "";
      var tag = document.createElement("span");
      tag.className = "hot-tag";
      tag.style.color = cls === "hot" ? "var(--gold)" : "var(--teal)";
      tag.textContent = label;
      row.appendChild(tag);
      nums.forEach(function (n) {
        var b = document.createElement("span");
        b.className = "mini-ball " + cls;
        b.textContent = n;
        row.appendChild(b);
      });
    }
    fillMiniRow("hot-nums", "热号", "hot", state.hotSet);
    fillMiniRow("cold-nums", "冷号", "cold", state.coldSet);

    // 折线图：近30期热号命中数
    var hits = st.recent.map(function (d) {
      return d.nums.filter(function (n) { return state.hotSet.indexOf(n) >= 0; }).length;
    }).reverse();
    var W = 326, H = 116, pad = 10;
    var min = Math.min.apply(null, hits), max = Math.max.apply(null, hits);
    var span = Math.max(1, max - min);
    var pts = hits.map(function (v, i) {
      var x = pad + (W - pad * 2) * i / Math.max(1, hits.length - 1);
      var y = H - 16 - (v - min) / span * (H - 42);
      return [x, y];
    });
    var line = pts.map(function (p, i) { return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); }).join(" ");
    var area = line + " L" + pts[pts.length - 1][0].toFixed(1) + " " + H + " L" + pts[0][0].toFixed(1) + " " + H + " Z";
    var dots = pts.filter(function (_, i) { return i % 5 === 0 || i === pts.length - 1; })
      .map(function (p) { return '<circle cx="' + p[0].toFixed(1) + '" cy="' + p[1].toFixed(1) + '" r="3.5" fill="#0E1620" stroke="#D4A75B" stroke-width="2"/>'; }).join("");
    $("trend-chart").innerHTML =
      '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" width="100%" height="' + H + '" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M0 28H' + W + 'M0 58H' + W + 'M0 88H' + W + '" stroke="#FFFFFF" stroke-opacity="0.08" stroke-dasharray="3 4"/>' +
      '<path d="' + area + '" fill="#D4A75B" fill-opacity="0.12"/>' +
      '<path d="' + line + '" fill="none" stroke="#D4A75B" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
      dots + '</svg>';

    // 近5期热号命中点阵（16 点）
    var wrap = $("hit-rows");
    wrap.innerHTML = "";
    state.data.slice(0, 5).forEach(function (d, idx) {
      var count = d.nums.filter(function (n) { return state.hotSet.indexOf(n) >= 0; }).length;
      var row = document.createElement("div");
      row.className = "hit-row";
      var lb = document.createElement("span");
      lb.className = "hit-issue";
      lb.textContent = d.code.slice(-3);
      row.appendChild(lb);
      var dotsBox = document.createElement("div");
      dotsBox.className = "hit-dots";
      for (var j = 0; j < 16; j++) {
        var dot = document.createElement("span");
        dot.className = "hit-dot" + (j < count ? " on" : "");
        dotsBox.appendChild(dot);
      }
      row.appendChild(dotsBox);
      var num = document.createElement("span");
      num.className = "hit-issue";
      num.style.textAlign = "right";
      num.textContent = count + " 个";
      row.appendChild(num);
      wrap.appendChild(row);
    });
  }

  // ===== 04 往期开奖 =====
  function filteredHistory() {
    var q = state.histQuery.trim();
    // 有搜索词时跨全部 120 期查找，避免近 30 期筛选把早期号挡掉
    var list = q ? state.data : state.data.slice(0, state.histRange);
    if (q) list = list.filter(function (d) { return d.code.indexOf(q) >= 0 || d.date.indexOf(q) >= 0; });
    return list;
  }

  function renderHistory() {
    var list = filteredHistory();
    var box = $("history-list");
    box.innerHTML = "";
    var shown = list.slice(0, state.histLimit);
    if (!shown.length) {
      var empty = document.createElement("div");
      empty.className = "card glass sel-empty";
      empty.style.textAlign = "center";
      empty.textContent = "没有匹配的开奖期号";
      box.appendChild(empty);
    }
    shown.forEach(function (d) {
      var card = document.createElement("div");
      card.className = "hist-card glass";
      var top = document.createElement("div");
      top.className = "row";
      top.innerHTML = '<span class="hist-issue">第 ' + d.code + ' 期</span><span class="hist-date">' + d.date + '（周' + (d.week || "--") + '）</span>';
      card.appendChild(top);
      var gold = goldSetOf(d);
      var rows = document.createElement("div");
      rows.style.display = "flex";
      rows.style.flexDirection = "column";
      rows.style.gap = "6px";
      for (var r = 0; r < 2; r++) {
        var ballRow = document.createElement("div");
        ballRow.className = "hist-ball-row";
        for (var c = 0; c < 10; c++) {
          var i = r * 10 + c;
          var n = d.nums[i];
          var b = document.createElement("span");
          b.className = "hist-ball" + (gold.indexOf(n) >= 0 ? " gold" : "");
          b.textContent = n;
          ballRow.appendChild(b);
        }
        rows.appendChild(ballRow);
      }
      card.appendChild(rows);
      var foot = document.createElement("div");
      foot.className = "row";
      foot.style.marginTop = "2px";
      foot.innerHTML = '<span class="hist-foot">销售额 ' + moneyStr(d.sales) + (d.pool ? ' · 奖池 ' + moneyStr(d.pool) : '') + '</span>' +
        '<button class="link-gold" type="button">查看详情</button>';
      card.appendChild(foot);
      var detail = document.createElement("div");
      detail.className = "hist-detail";
      detail.innerHTML = "开奖日期：" + d.date + "（周" + (d.week || "--") + "）<br>" +
        "开奖号码：" + d.nums.join(" · ") + "<br>" +
        "销售额：" + (Number(d.sales || 0).toLocaleString("zh-CN") || "--") + " 元" +
        (d.pool ? "<br>奖池金额：" + Number(d.pool).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " 元" : "");
      card.appendChild(detail);
      foot.querySelector("button").onclick = function () { detail.classList.toggle("show"); };
      box.appendChild(card);
    });
    var more = $("btn-more");
    more.style.display = state.histLimit < list.length ? "block" : "none";
    more.textContent = "查看更早开奖（剩余 " + (list.length - shown.length) + " 期）";
  }

  function renderAll() {
    renderToday();
    renderPicker();
    renderTrend();
    renderHistory();
  }

  // ===== 导航 =====
  function switchTab(i) {
    state.tab = i;
    var screens = document.querySelectorAll(".screen");
    for (var k = 0; k < screens.length; k++) screens[k].classList.toggle("active", k === i);
    var tabs = $("tabbar").querySelectorAll(".tab");
    for (var t = 0; t < tabs.length; t++) tabs[t].classList.toggle("active", t === i);
    $("scroll-area").scrollTop = 0;
    if (i === 0) renderToday();
  }

  // ===== 检查更新（打开即查 / 切回前台查 / 每分钟轮询）=====
  async function checkUpdate(manual) {
    if (updating) return;
    try {
      var r = await fetch("./version.json?t=" + Date.now(), { cache: "no-store" });
      if (!r.ok) throw new Error("version");
      var v = await r.json();
      var remote = String(v.version || "");
      if (!remote) return;
      remoteVersion = remote;
      var seen = localStorage.getItem(STORAGE_SEEN) || "";
      if (!seen) {
        // 首次安装：静默记住当前版本，避免刚装好就误报更新
        localStorage.setItem(STORAGE_SEEN, remote);
        if (manual) toast("已是最新 " + remote);
        return;
      }
      if (remote !== seen) {
        $("update-banner-title").textContent = "发现新版本 " + remote;
        $("update-banner-note").textContent = String(v.note || "点击立即更新到最新版");
        $("update-banner-cta").textContent = "立即更新 ›";
        $("update-banner").classList.add("show");
        if (manual) toast("发现新版本 " + remote + "，点上方横幅更新");
      } else {
        $("update-banner").classList.remove("show");
        if (manual) toast("已是最新 " + remote);
      }
    } catch (e) {
      if (manual) toast("检查更新失败，请联网后重试");
    }
  }

  function doUpdate() {
    if (updating) return;
    updating = true;
    $("update-banner-title").textContent = "正在更新…";
    $("update-banner-note").textContent = "清理缓存并加载新版本";
    $("update-banner-cta").textContent = "请稍候";
    if (remoteVersion) localStorage.setItem(STORAGE_SEEN, remoteVersion);
    var settled = false;
    function reloadFresh() {
      if (settled) return;
      settled = true;
      var url = location.href.split("#")[0];
      url += (url.indexOf("?") < 0 ? "?" : "&") + "_upd=" + Date.now();
      location.replace(url + (location.hash || ""));
    }
    var p = Promise.resolve();
    if ("caches" in window) {
      p = Promise.race([
        caches.keys().then(function (keys) { return Promise.all(keys.map(function (k) { return caches.delete(k); })); }),
        new Promise(function (r) { setTimeout(r, 800); })
      ]);
    }
    p.then(function () {
      if (window.registration && window.registration.update) {
        try { window.registration.update(); } catch (e) {}
      }
      reloadFresh();
    }, reloadFresh);
    setTimeout(reloadFresh, 1200);
  }

  // ===== 初始化 =====
  function init() {
    // 导航
    var tabs = $("tabbar").querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i++) {
      (function (idx) { tabs[idx].onclick = function () { switchTab(idx); }; })(i);
    }
    $("play-seg").addEventListener("scroll", function () {}, { passive: true });
    $("mode-row").querySelectorAll(".mode-btn").forEach(function (btn) {
      btn.onclick = function () {
        state.mode = btn.dataset.mode;
        clearSelection();
        renderPicker();
      };
    });
    $("dan-slot-dan").onclick = function () { state.danSlot = "dan"; renderPicker(); };
    $("dan-slot-tuo").onclick = function () { state.danSlot = "tuo"; renderPicker(); };
    $("sel-count").onclick = function () { clearSelection(); renderPicker(); renderToday(); toast("已清空选号"); };
    $("btn-quick").onclick = function () { quickPick(false); };
    $("btn-generate").onclick = showResult;
    $("result-close").onclick = function () { $("result-mask").classList.remove("show"); };
    $("result-mask").onclick = function (e) { if (e.target === $("result-mask")) $("result-mask").classList.remove("show"); };

    $("btn-home-quick").onclick = function () {
      switchTab(1);
      state.mode = "single";
      quickPick(false);
    };
    $("btn-home-trend2").onclick = function () { switchTab(2); };
    $("btn-home-trend").onclick = function () { toast("每日 21:30 开奖，可在日历中设置提醒"); };
    $("btn-refresh").onclick = function () { loadData(false); };
    $("data-updated").onclick = function () { loadData(false); };
    $("btn-check-update").onclick = function () { checkUpdate(true); };
    $("update-banner").onclick = doUpdate;
    $("filter-pill").onclick = function () {
      state.histRange = state.histRange === 30 ? 120 : 30;
      state.histLimit = 3;
      $("filter-pill").textContent = state.histRange === 30 ? "近 30 期" : "全部 120 期";
      renderHistory();
    };
    $("hist-search").addEventListener("input", function (e) {
      state.histQuery = e.target.value;
      state.histLimit = 3;
      renderHistory();
    });
    $("btn-more").onclick = function () { state.histLimit += 5; renderHistory(); };

    tickCountdown();
    setInterval(tickCountdown, 1000);
    var m = /^#tab=([0-3])$/.exec(location.hash || "");
    if (m) switchTab(Number(m[1]));
    loadData(true);
    checkUpdate(false);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) checkUpdate(false); });
    window.addEventListener("focus", function () { checkUpdate(false); });
    setInterval(function () { if (!document.hidden) checkUpdate(false); }, UPDATE_POLL_MS);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").then(function (reg) { window.registration = reg; }).catch(function () {});
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
