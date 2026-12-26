(() => {
  'use strict';

  /* ══════════════════════════════════════════════════════════
     常量与基础工具
     ══════════════════════════════════════════════════════════ */

  const STORAGE_KEY = 'efficient-todo.v2';
  const FOCUS_FRAC = 0.84;
  const GAP = 8;
  const REMARK_MIN_LINES = 4;
  const REMARK_MAX_LINES = 12;
  const SWIPE_ACTION_WIDTH = 76;
  const SWIPE_DIRECT_WIDTH = 132;
  const EDITOR_OPEN_MS = 300;
  const EDITOR_CLOSE_MS = 200;
  const EDITOR_DESKTOP_LIFT = 40;
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const QUADS = {
    1: { name: '马上做', note: '很重要，也很紧急', icon: 'bolt' },
    2: { name: '计划做', note: '很重要，但不紧急', icon: 'flag' },
    3: { name: '委派做', note: '不重要，但很紧急', icon: 'clock' },
    4: { name: '有空做', note: '不重要，也不紧急', icon: 'leaf' }
  };

  const $ = (id) => document.getElementById(id);
  const mqDesktop = window.matchMedia('(min-width: 920px)');
  const mqWide = window.matchMedia('(min-width: 1440px)');
  const isDesktop = () => mqDesktop.matches;
  const isMobile = () => !mqDesktop.matches;
  const isWide = () => mqWide.matches;

  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const pad2 = (n) => String(n).padStart(2, '0');
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
  const validTime = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

  const dom = {
    app: $('app'),
    stage: $('stage'),
    board: $('board'),
    headerDate: $('headerDate'),
    addTaskBtn: $('addTaskBtn'),
    exportBtn: $('exportBtn'),
    importBtn: $('importBtn'),
    archiveBtn: $('archiveBtn'),
    archivePanel: $('archivePanel'),
    archiveScroll: $('archiveScroll'),
    archiveCount: $('archiveCount'),
    searchInput: $('searchInput'),
    searchClear: $('searchClear'),
    dragLayer: $('dragLayer'),
    editorLayer: $('editorLayer'),
    editorScrim: $('editorScrim'),
    editorCard: $('editorCard'),
    editorContent: $('editorContent'),
    editorHeading: $('editorHeading'),
    editorClose: $('editorClose'),
    editorHead: $('editorHead'),
    edTitle: $('edTitle'),
    edQuads: $('edQuads'),
    edQuadNote: $('edQuadNote'),
    edRemark: $('edRemark'),
    edTime: $('edTime'),
    edDelete: $('edDelete'),
    edCancel: $('edCancel'),
    edSave: $('edSave'),
    importLayer: $('importLayer'),
    importScrim: $('importScrim'),
    importCard: $('importCard'),
    importFileName: $('importFileName'),
    importCount: $('importCount'),
    importMerge: $('importMerge'),
    importReplace: $('importReplace'),
    importClose: $('importClose'),
    importCancel: $('importCancel'),
    importFile: $('importFile'),
    toastHost: $('toastHost'),
    safeProbe: $('safeProbe')
  };

  const state = {
    tasks: [],
    focused: 0,
    freshDone: [new Set(), new Set(), new Set(), new Set(), new Set()],
    archiveOpen: false,
    sidebarOpen: true,
    detailOpen: false,
    detailId: null,
    editorOpen: false,
    editingId: null,
    editorQ: 1,
    editorOrigin: null,
    importOpen: false
  };

  let archiveQuery = '';
  let archiveCleanupTimer = 0;
  let pendingImport = null;
  let archiveDimmed = false;

  let toastEl = null;
  let toastTimer = 0;
  let toastRemoveTimer = 0;

  let editorPos = null;
  let editorDrag = null;
  let editorClosing = false;
  let editorAnim = null;
  let layoutAnimRaf = 0;

  let boardAnim = null;
  let lastBoardW = -1;
  let lastBoardH = -1;
  let lastViewportDesktop = isDesktop();
  let viewportRaf = 0;
  let resizeRaf = 0;
  let lastRenderedDay = 0;

  let suppressClickUntil = 0;
  let pendingDrag = null;
  let activeDrag = null;
  let dragTouchHandler = null;
  let pendingSheet = null;
  let activeSheet = null;
  let pendingSwipe = null;
  let activeSwipe = null;
  let openSwipe = null;

  let uidCounter = 0;
  let historyGuardCount = 0;
  let pendingHistorySteps = [];

  /* ══════════════════════════════════════════════════════════
     数据与清洗
     ══════════════════════════════════════════════════════════ */

  function uid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
      }
    } catch (_) { /* fall through */ }
    uidCounter += 1;
    return 't-' + Date.now().toString(36) + '-' + uidCounter.toString(36) + '-' +
      Math.random().toString(36).slice(2, 10);
  }

  function uniqueId(used) {
    let id = uid();
    let tries = 0;
    while (used && used.has(id) && tries < 30) {
      id = uid();
      tries += 1;
    }
    return id;
  }

  function sanitizeTasks(input) {
    if (!Array.isArray(input)) return [];
    const out = [];
    const used = new Set();
    const now = Date.now();
    for (let i = 0; i < input.length; i += 1) {
      const raw = input[i];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      if (typeof raw.title !== 'string') continue;
      const title = raw.title.trim();
      if (!title) continue;
      let id = typeof raw.id === 'string' ? raw.id.trim() : '';
      if (!id || used.has(id)) id = uniqueId(used);
      used.add(id);
      const quadrant = [1, 2, 3, 4].includes(raw.quadrant) ? raw.quadrant : 1;
      const done = Boolean(raw.done);
      const remark = typeof raw.remark === 'string' ? raw.remark : '';
      const createdAt = validTime(raw.createdAt) ? raw.createdAt : now;
      const updatedAt = validTime(raw.updatedAt) ? raw.updatedAt : null;
      const completedAt = done && validTime(raw.completedAt) ? raw.completedAt : null;
      out.push({ id, title, quadrant, done, remark, createdAt, updatedAt, completedAt });
    }
    return out;
  }

  function cloneTasks(list) {
    return list.map((t) => ({
      id: t.id,
      title: t.title,
      quadrant: t.quadrant,
      done: t.done,
      remark: t.remark,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      completedAt: t.completedAt
    }));
  }

  function loadLocalTasks() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (_) {
      return [];
    }
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return sanitizeTasks(parsed);
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.tasks)) {
        return sanitizeTasks(parsed.tasks);
      }
      return [];
    } catch (_) {
      return [];
    }
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, tasks: state.tasks }));
      return true;
    } catch (_) {
      showToast('保存失败：浏览器存储空间不足', 4000);
      return false;
    }
  }

  function findTask(id) {
    return state.tasks.find((t) => t.id === id) || null;
  }

  function pendingInQuad(q) {
    return state.tasks.filter((t) => t.quadrant === q && !t.done);
  }

  function clearFreshDone() {
    for (let q = 1; q <= 4; q += 1) state.freshDone[q].clear();
  }

  /* ══════════════════════════════════════════════════════════
     日期格式
     ══════════════════════════════════════════════════════════ */

  function startOfDay(ts) {
    const d = new Date(ts);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function yesterdayStart(now) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
  }

  function weekdayOf(d) {
    return WEEKDAYS[d.getDay()];
  }

  function headerDateText(now) {
    return (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + weekdayOf(now);
  }

  function dayLabel(ts) {
    if (!validTime(ts)) return '更早';
    const d = new Date(ts);
    const now = new Date();
    const day = startOfDay(ts);
    if (day === startOfDay(now.getTime())) return '今天';
    if (day === yesterdayStart(now)) return '昨天';
    if (d.getFullYear() === now.getFullYear()) {
      return (d.getMonth() + 1) + '.' + d.getDate();
    }
    return String(d.getFullYear()).slice(-2) + '.' + (d.getMonth() + 1) + '.' + d.getDate();
  }

  function fullDateText(d, now) {
    const year = d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '年' : '';
    return year + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + weekdayOf(d);
  }

  function archiveGroupLabels(ts) {
    if (!validTime(ts)) return { day: '更早', date: '未记录完成时间' };
    const now = new Date();
    const d = new Date(ts);
    const day = startOfDay(ts);
    if (day === startOfDay(now.getTime())) {
      return { day: '今天', date: fullDateText(d, now) };
    }
    if (day === yesterdayStart(now)) {
      return { day: '昨天', date: fullDateText(d, now) };
    }
    const yearPrefix = d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '年' : '';
    return { day: (d.getMonth() + 1) + '月' + d.getDate() + '日', date: yearPrefix + weekdayOf(d) };
  }

  function detailTimePart(ts) {
    const d = new Date(ts);
    const now = new Date();
    const year = d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '年' : '';
    return year + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function detailTimeText(task) {
    const edited = validTime(task.updatedAt);
    let text = (edited ? '修改于 ' : '创建于 ') + detailTimePart(edited ? task.updatedAt : task.createdAt);
    if (task.done && validTime(task.completedAt)) {
      text += ' · 完成于 ' + detailTimePart(task.completedAt);
    }
    return text;
  }

  function renderHeaderDate() {
    dom.headerDate.textContent = headerDateText(new Date());
  }

  function tickClock() {
    renderHeaderDate();
    const day = startOfDay(Date.now());
    if (lastRenderedDay && day !== lastRenderedDay) {
      lastRenderedDay = day;
      if (!state.editorOpen) renderBoard({ animate: false });
      renderArchive();
    } else if (!lastRenderedDay) {
      lastRenderedDay = day;
    }
  }

  /* ══════════════════════════════════════════════════════════
     转义与提示条
     ══════════════════════════════════════════════════════════ */

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
  }

  function shortTitle(title) {
    const chars = Array.from(title);
    return chars.length > 12 ? chars.slice(0, 12).join('') + '…' : title;
  }

  function hideToast() {
    if (!toastEl) return;
    const el = toastEl;
    toastEl = null;
    clearTimeout(toastTimer);
    toastTimer = 0;
    el.classList.remove('show');
    el.classList.add('hide');
    el.style.pointerEvents = 'none';
    clearTimeout(toastRemoveTimer);
    toastRemoveTimer = window.setTimeout(() => {
      if (el.parentNode) el.remove();
    }, 220);
  }

  function showToast(text, duration, action) {
    clearTimeout(toastTimer);
    clearTimeout(toastRemoveTimer);
    dom.toastHost.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'toast' + (action ? '' : ' no-action');
    el.setAttribute('role', 'status');
    const textEl = document.createElement('span');
    textEl.className = 'toast-text';
    textEl.textContent = text;
    el.appendChild(textEl);
    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = action.label || '撤销';
      btn.addEventListener('click', () => {
        hideToast();
        if (typeof action.onClick === 'function') action.onClick();
      });
      el.appendChild(btn);
    }
    dom.toastHost.appendChild(el);
    toastEl = el;
    requestAnimationFrame(() => {
      if (toastEl === el) el.classList.add('show');
    });
    toastTimer = window.setTimeout(() => {
      if (toastEl === el) hideToast();
    }, Math.max(500, duration || 3000));
  }

  /* ══════════════════════════════════════════════════════════
     历史保护层
     ══════════════════════════════════════════════════════════ */

  function desiredHistoryDepth() {
    if (isDesktop()) {
      return (state.editorOpen ? 1 : 0) + (state.importOpen ? 1 : 0);
    }
    return (state.focused !== 0 ? 1 : 0) +
      (state.archiveOpen ? 1 : 0) +
      (state.editorOpen ? 1 : 0) +
      (state.importOpen ? 1 : 0);
  }

  function syncHistory() {
    if (pendingHistorySteps.length) return;
    const desired = desiredHistoryDepth();
    if (historyGuardCount < desired) {
      while (historyGuardCount < desired) {
        try {
          history.pushState({ todoGuard: true }, '');
          historyGuardCount += 1;
        } catch (_) {
          break;
        }
      }
    } else if (historyGuardCount > desired) {
      const steps = historyGuardCount - desired;
      historyGuardCount -= steps;
      pendingHistorySteps.push(steps);
      try {
        history.go(-steps);
      } catch (_) {
        pendingHistorySteps.pop();
      }
    }
  }

  function dismissTopLayer() {
    if (state.importOpen) {
      closeImport();
      return;
    }
    if (state.editorOpen) {
      closeEditor();
      return;
    }
    if (isMobile() && state.archiveOpen) {
      closeArchiveSheet();
      return;
    }
    if (isMobile() && state.focused !== 0) {
      setFocused(0, { animate: true });
    }
  }

  function onPopState() {
    if (pendingHistorySteps.length) {
      pendingHistorySteps.shift();
      syncHistory();
      return;
    }
    historyGuardCount = Math.max(0, historyGuardCount - 1);
    dismissTopLayer();
    syncHistory();
  }

  /* ══════════════════════════════════════════════════════════
     画板布局与渲染
     ══════════════════════════════════════════════════════════ */

  const qcards = [];
  for (let q = 1; q <= 4; q += 1) {
    const el = document.createElement('div');
    el.className = 'qcard q' + q;
    el.dataset.q = String(q);
    dom.board.appendChild(el);
    qcards.push(el);
  }

  function previewCap(height) {
    return Math.max(1, Math.min(8, Math.floor((height - 58) / 24)));
  }

  function computeLayout() {
    const bw = dom.board.clientWidth;
    const bh = dom.board.clientHeight;
    const rects = [null, null, null, null, null];
    if (isDesktop()) {
      if (isWide()) {
        const colW = Math.max(0, Math.floor((bw - 24) / 4));
        for (let q = 1; q <= 4; q += 1) {
          const x = (q - 1) * (colW + GAP);
          const w = q === 4 ? Math.max(0, bw - 3 * (colW + GAP)) : colW;
          rects[q] = { x, y: 0, w, h: bh };
        }
      } else {
        const cw = Math.max(0, (bw - GAP) / 2);
        const ch = Math.max(0, (bh - GAP) / 2);
        rects[1] = { x: 0, y: 0, w: cw, h: ch };
        rects[2] = { x: cw + GAP, y: 0, w: cw, h: ch };
        rects[3] = { x: 0, y: ch + GAP, w: cw, h: ch };
        rects[4] = { x: cw + GAP, y: ch + GAP, w: cw, h: ch };
      }
      return rects;
    }

    if (state.focused === 0) {
      const cw = Math.max(0, (bw - GAP) / 2);
      const ch = Math.max(0, (bh - GAP) / 2);
      rects[1] = { x: 0, y: 0, w: cw, h: ch };
      rects[2] = { x: cw + GAP, y: 0, w: cw, h: ch };
      rects[3] = { x: 0, y: ch + GAP, w: cw, h: ch };
      rects[4] = { x: cw + GAP, y: ch + GAP, w: cw, h: ch };
      return rects;
    }

    const usableW = Math.max(0, bw - GAP);
    const usableH = Math.max(0, bh - GAP);
    const wL = Math.round(usableW * FOCUS_FRAC);
    const wR = Math.max(0, usableW - wL);
    const hL = Math.round(usableH * FOCUS_FRAC);
    const hR = Math.max(0, usableH - hL);
    const cols = [0, 0, 1, 0, 1];
    const rows = [0, 0, 0, 1, 1];
    const fq = state.focused;
    const fCol = cols[fq];
    const fRow = rows[fq];
    // 聚焦块贴住它所在的总览角落：在左列/上行时，小条在右/下；反之亦然。
    const colX = [0, 0];
    const colW = [0, 0];
    if (fCol === 0) {
      colX[0] = 0; colW[0] = wL;
      colX[1] = wL + GAP; colW[1] = wR;
    } else {
      colX[0] = 0; colW[0] = wR;
      colX[1] = wR + GAP; colW[1] = wL;
    }
    const rowY = [0, 0];
    const rowH = [0, 0];
    if (fRow === 0) {
      rowY[0] = 0; rowH[0] = hL;
      rowY[1] = hL + GAP; rowH[1] = hR;
    } else {
      rowY[0] = 0; rowH[0] = hR;
      rowY[1] = hR + GAP; rowH[1] = hL;
    }
    for (let q = 1; q <= 4; q += 1) {
      const col = cols[q];
      const row = rows[q];
      rects[q] = { x: colX[col], y: rowY[row], w: colW[col], h: rowH[row] };
    }
    return rects;
  }

  function modeFor(q) {
    if (isDesktop()) return 'full';
    if (state.focused === 0) return 'grid';
    return state.focused === q ? 'focus' : 'peek';
  }

  function applyRect(card, r) {
    card.style.left = r.x + 'px';
    card.style.top = r.y + 'px';
    card.style.width = r.w + 'px';
    card.style.height = r.h + 'px';
  }

  function positionCards(rects) {
    for (let q = 1; q <= 4; q += 1) {
      if (rects[q]) applyRect(qcards[q - 1], rects[q]);
    }
  }

  function captureCardRects() {
    const rects = [null];
    for (let q = 1; q <= 4; q += 1) {
      const card = qcards[q - 1];
      let x = parseFloat(card.style.left);
      let y = parseFloat(card.style.top);
      let w = parseFloat(card.style.width);
      let h = parseFloat(card.style.height);
      if (!Number.isFinite(x)) x = 0;
      if (!Number.isFinite(y)) y = 0;
      if (!Number.isFinite(w)) w = card.offsetWidth;
      if (!Number.isFinite(h)) h = card.offsetHeight;
      rects[q] = { x, y, w, h };
    }
    return rects;
  }

  function cancelBoardAnim() {
    if (boardAnim) {
      cancelAnimationFrame(boardAnim.raf);
      boardAnim = null;
    }
  }

  function animateBoardRects(fromRects, toRects) {
    cancelBoardAnim();
    const start = performance.now();
    const duration = 300;
    const frame = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const e = easeOutCubic(p);
      for (let q = 1; q <= 4; q += 1) {
        const a = fromRects[q];
        const b = toRects[q];
        applyRect(qcards[q - 1], {
          x: a.x + (b.x - a.x) * e,
          y: a.y + (b.y - a.y) * e,
          w: a.w + (b.w - a.w) * e,
          h: a.h + (b.h - a.h) * e
        });
      }
      if (p < 1) {
        boardAnim = { raf: requestAnimationFrame(frame) };
      } else {
        boardAnim = null;
        positionCards(toRects);
      }
    };
    boardAnim = { raf: requestAnimationFrame(frame) };
  }

  function icon(name, cls) {
    return '<svg class="icon' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#icon-' + name + '"></use></svg>';
  }

  function taskRowHTML(task, done, compact) {
    const title = esc(task.title);
    const stamp = done && compact ? dayLabel(task.completedAt) : dayLabel(task.createdAt);
    const status = done ? 'done' : 'pending';
    const checkLabel = done ? '恢复为待办：' : '完成任务：';
    const rowLabel = done && compact ? '查看已完成任务：' : (done ? '查看已完成任务：' : '编辑任务：');
    return '<div class="task-row ' + status + ' q' + task.quadrant + '" data-task-id="' + esc(task.id) +
      '" data-q="' + task.quadrant + '" role="button" aria-label="' + esc(rowLabel + task.title) + '">' +
      '<button class="task-check" type="button" data-action="toggle" aria-label="' + esc(checkLabel + task.title) + '">' +
      '<span class="ring">' + icon('check-thin', 'check-icon') + '</span></button>' +
      '<div class="task-main"><div class="task-title">' + title + '</div>' +
      (!compact && task.remark ? '<div class="task-remark">' + esc(task.remark) + '</div>' : '') +
      '</div><span class="task-stamp">' + esc(stamp) + '</span></div>';
  }

  function quickAddHTML(q) {
    const name = esc(QUADS[q].name);
    return '<div class="f-quick">' +
      '<button class="q-add" type="button" data-action="new-task" aria-label="新建' + name + '任务">' + icon('plus') + '</button>' +
      '<input class="q-input" type="text" maxlength="200" placeholder="添加任务…" enterkeyhint="done" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="在' + name + '中添加任务">' +
      '<button class="q-send" type="button" data-action="quick-add" aria-label="添加任务">' + icon('arrow-up') + '</button>' +
      '</div>';
  }

  function cardHeadHTML(q, withClose, withAdd) {
    const info = QUADS[q];
    const addLabel = '新建' + info.name + '任务';
    return '<div class="f-head">' + '<span class="quad-dot"></span>' +
      '<span class="f-title">' + info.name + '</span>' +
      (withClose ? '<button class="f-close" type="button" data-action="close-focus" aria-label="返回总览">' + icon('close') + '</button>' : '') +
      (withAdd ? '<button class="f-head-add" type="button" data-action="new-task" aria-label="' + addLabel + '" title="' + addLabel + '">' + icon('plus') + '</button>' : '') +
      '</div><div class="f-note">' + info.note + '</div>';
  }

  function cardHTML(q, mode, rect) {
    if (mode === 'grid') {
      const pending = pendingInQuad(q);
      const cap = previewCap(rect.h);
      let preview = '';
      if (!pending.length) {
        preview = '<div class="g-empty">暂无待办</div>';
      } else if (pending.length > cap) {
        if (cap >= 2) {
          const shown = pending.slice(0, cap - 1);
          preview = shown.map((t) => '<div class="g-row"><span class="g-bullet"></span><span class="g-row-title">' + esc(t.title) + '</span></div>').join('');
          preview += '<div class="g-more">+ 还有 ' + (pending.length - (cap - 1)) + ' 项</div>';
        } else {
          preview = '<div class="g-row"><span class="g-bullet"></span><span class="g-row-title">' + esc(pending[0].title) + '</span></div>';
        }
      } else {
        preview = pending.map((t) => '<div class="g-row"><span class="g-bullet"></span><span class="g-row-title">' + esc(t.title) + '</span></div>').join('');
      }
      return '<div class="g-head"><span class="quad-dot"></span><span class="g-title">' + QUADS[q].name + '</span></div>' +
        '<div class="g-note">' + QUADS[q].note + '</div><div class="g-preview">' + preview + '</div>';
    }

    if (mode === 'peek') {
      const count = pendingInQuad(q).length;
      const orientation = rect.w > rect.h ? 'peek-h' : 'peek-v';
      return '<span class="peek-dot"></span><span class="peek-name">' + QUADS[q].name + '</span>' +
        '<span class="peek-note">' + QUADS[q].note + '</span><span class="peek-count">' + count + '</span>' +
        '<span class="peek-orientation" hidden>' + orientation + '</span>';
    }

    const isFull = mode === 'full';
    const isFocus = mode === 'focus';
    let list = [];
    if (isFull) {
      list = pendingInQuad(q);
    } else if (isFocus) {
      list = state.tasks.filter((t) => t.quadrant === q && (!t.done || state.freshDone[q].has(t.id)));
    }
    const rows = list.map((t) => taskRowHTML(t, t.done, false)).join('');
    return cardHeadHTML(q, isFocus, isFull) +
      '<div class="f-scroll">' + (rows || '<div class="quad-empty">暂无待办</div>') + '</div>' +
      quickAddHTML(q);
  }

  function renderBoard(options) {
    const opts = options || {};
    cancelBoardAnim();
    const rects = computeLayout();
    const animate = Boolean(opts.animate && opts.fromRects && isMobile());
    for (let q = 1; q <= 4; q += 1) {
      const card = qcards[q - 1];
      const rect = rects[q];
      const mode = modeFor(q);
      const cls = 'qcard q' + q + ' ' + mode + (mode === 'peek' ? (rect.w > rect.h ? ' peek-h' : ' peek-v') : '');
      card.className = cls;
      card.dataset.mode = mode;
      card.dataset.previewCap = mode === 'grid' ? String(previewCap(rect.h)) : '';
      card.innerHTML = cardHTML(q, mode, rect);
      card._targetRect = rect;
    }
    lastBoardW = dom.board.clientWidth;
    lastBoardH = dom.board.clientHeight;
    if (animate) {
      positionCards(opts.fromRects);
      animateBoardRects(opts.fromRects, rects);
    } else {
      positionCards(rects);
    }
  }

  function layoutBoardOnly() {
    const rects = computeLayout();
    const needRebuild = [1, 2, 3, 4].some((q) => {
      const mode = qcards[q - 1].dataset.mode;
      return mode === 'grid' && String(previewCap(rects[q].h)) !== qcards[q - 1].dataset.previewCap;
    });
    if (needRebuild) {
      renderBoard({ animate: false });
    } else {
      for (let q = 1; q <= 4; q += 1) qcards[q - 1]._targetRect = rects[q];
      positionCards(rects);
    }
  }

  function setFocused(q, options) {
    if (isDesktop()) {
      state.focused = 0;
      clearFreshDone();
      syncHistory();
      return;
    }
    const opts = options || {};
    if (state.focused === q) return;
    const fromRects = opts.animate ? captureCardRects() : null;
    state.focused = q;
    clearFreshDone();
    syncHistory();
    renderBoard({ animate: Boolean(fromRects), fromRects });
    updateBoardPresentation();
  }

  /* ══════════════════════════════════════════════════════════
     归档面板、搜索与显示状态
     ══════════════════════════════════════════════════════════ */

  function renderArchiveEmpty(kind) {
    const isSearch = kind === 'search';
    return '<div class="archive-empty"><div class="archive-empty-icon">' +
      icon(isSearch ? 'search' : 'archive') + '</div>' +
      '<div class="archive-empty-title">' + (isSearch ? '没有找到匹配的任务' : '还没有完成的任务') + '</div>' +
      '<div class="archive-empty-desc">' + (isSearch ? '换个关键字试试' : '在象限里点圆圈完成任务，会按时间收在这里') + '</div></div>';
  }

  function updateSearchClear() {
    dom.searchClear.hidden = dom.searchInput.value.length === 0;
  }

  function archiveRowHTML(task) {
    return '<div class="archive-swipe" data-swipe-id="' + esc(task.id) + '">' +
      '<div class="swipe-delete-action" aria-hidden="true">' +
      '<button class="swipe-delete-btn" type="button" data-action="swipe-delete" data-task-id="' + esc(task.id) +
      '" tabindex="-1" aria-label="' + esc('删除已完成任务：' + task.title) + '">删除</button></div>' +
      taskRowHTML(task, true, true) + '</div>';
  }

  function renderArchive() {
    if (isMobile() && !state.archiveOpen) {
      if (!archiveCleanupTimer) {
        dom.archiveScroll.innerHTML = '';
        dom.archiveCount.textContent = '';
      }
      return;
    }
    // 列表重绘后旧行已不存在，旧的手势及展开状态一并作废。
    pendingSwipe = null;
    activeSwipe = null;
    openSwipe = null;
    updateSearchClear();
    const done = state.tasks.filter((t) => t.done);
    if (!done.length) {
      dom.archiveCount.textContent = '';
      dom.archiveScroll.innerHTML = renderArchiveEmpty('archive');
      return;
    }
    const query = archiveQuery.trim().toLowerCase();
    const filtered = query
      ? done.filter((t) => t.title.toLowerCase().includes(query) || t.remark.toLowerCase().includes(query))
      : done.slice();
    if (query) {
      dom.archiveCount.textContent = filtered.length ? '找到 ' + filtered.length + ' 项' : '';
    } else {
      dom.archiveCount.textContent = '按完成时间 · 共 ' + done.length + ' 项';
    }
    if (!filtered.length) {
      dom.archiveScroll.innerHTML = renderArchiveEmpty('search');
      return;
    }
    filtered.sort((a, b) => {
      const av = validTime(a.completedAt) ? a.completedAt : -Infinity;
      const bv = validTime(b.completedAt) ? b.completedAt : -Infinity;
      return bv - av;
    });
    const groups = new Map();
    filtered.forEach((t) => {
      const key = validTime(t.completedAt) ? String(startOfDay(t.completedAt)) : 'none';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    });
    let html = '';
    groups.forEach((items, key) => {
      const ts = key === 'none' ? null : Number(key);
      const labels = archiveGroupLabels(ts);
      html += '<section class="archive-group" aria-label="' + esc(labels.day) + '">' +
        '<div class="archive-group-head"><span class="archive-day">' + esc(labels.day) + '</span>' +
        '<span class="archive-date">' + esc(labels.date) + '</span>' +
        '<span class="archive-group-count">共 ' + items.length + ' 项</span></div>' +
        items.map((t) => archiveRowHTML(t)).join('') + '</section>';
    });
    dom.archiveScroll.innerHTML = html;
  }

  function setSwipeOpen(row, taskId) {
    const wrap = row.closest('.archive-swipe');
    const action = wrap ? wrap.querySelector('.swipe-delete-action') : null;
    const btn = wrap ? wrap.querySelector('.swipe-delete-btn') : null;
    if (wrap) wrap.classList.add('swipe-revealed');
    if (action) action.setAttribute('aria-hidden', 'false');
    if (btn) btn.tabIndex = 0;
    row.classList.remove('swiping');
    row.classList.add('swipe-open');
    row.style.transform = 'translate3d(-' + SWIPE_ACTION_WIDTH + 'px, 0, 0)';
    openSwipe = { taskId, row };
  }

  function closeOpenSwipe() {
    if (!openSwipe) return;
    const row = openSwipe.row;
    if (row && row.isConnected) {
      row.classList.remove('swipe-open', 'swiping');
      row.style.transform = '';
      const wrap = row.closest('.archive-swipe');
      if (wrap) {
        wrap.classList.remove('swipe-revealed');
        const action = wrap.querySelector('.swipe-delete-action');
        const btn = wrap.querySelector('.swipe-delete-btn');
        if (action) action.setAttribute('aria-hidden', 'true');
        if (btn) btn.tabIndex = -1;
      }
    }
    openSwipe = null;
  }

  function resetSwipeState() {
    pendingSwipe = null;
    if (activeSwipe) {
      if (activeSwipe.row) {
        activeSwipe.row.classList.remove('swiping');
        activeSwipe.row.style.transform = '';
      }
      activeSwipe = null;
    }
    closeOpenSwipe();
  }

  function beginPendingSwipe(e, row) {
    const alreadyOpen = Boolean(openSwipe && openSwipe.taskId === row.dataset.taskId);
    pendingSwipe = {
      pointerId: e.pointerId,
      row,
      taskId: row.dataset.taskId,
      startX: e.clientX,
      startY: e.clientY,
      baseX: alreadyOpen ? -SWIPE_ACTION_WIDTH : 0,
      mobile: isMobile()
    };
  }

  function updateSwipeTo(dx) {
    const swipe = activeSwipe;
    if (!swipe) return;
    const x = clamp(swipe.baseX + dx, -swipe.maxSwipe, 0);
    swipe.currentX = x;
    swipe.row.style.transform = 'translate3d(' + x + 'px, 0, 0)';
  }

  function startActiveSwipe(e) {
    const pending = pendingSwipe;
    if (!pending) return;
    pendingSwipe = null;
    if (pendingDrag && pendingDrag.pointerId === pending.pointerId && pendingDrag.source === 'archive') {
      clearTimeout(pendingDrag.timer);
      try { pendingDrag.row.releasePointerCapture(pendingDrag.pointerId); } catch (_) { /* ignore */ }
      pendingDrag = null;
    }
    if (pendingSheet && pendingSheet.pointerId === pending.pointerId) pendingSheet = null;
    if (openSwipe && openSwipe.taskId !== pending.taskId) closeOpenSwipe();
    const alreadyOpen = Boolean(openSwipe && openSwipe.taskId === pending.taskId);
    const row = pending.row;
    if (alreadyOpen) {
      pending.baseX = -SWIPE_ACTION_WIDTH;
      openSwipe = null;
    }
    const wrap = row.closest('.archive-swipe');
    if (wrap) {
      wrap.classList.remove('swipe-revealed');
      const action = wrap.querySelector('.swipe-delete-action');
      const btn = wrap.querySelector('.swipe-delete-btn');
      if (action) action.setAttribute('aria-hidden', 'true');
      if (btn) btn.tabIndex = -1;
    }
    row.classList.remove('swipe-open');
    row.classList.add('swiping');
    const rowWidth = row.offsetWidth || 300;
    activeSwipe = {
      pointerId: pending.pointerId,
      row,
      taskId: pending.taskId,
      startX: pending.startX,
      startY: pending.startY,
      baseX: pending.baseX,
      currentX: pending.baseX,
      fromOpen: pending.baseX < 0,
      maxSwipe: Math.min(176, Math.max(108, Math.round(rowWidth * 0.58)))
    };
    updateSwipeTo(e.clientX - pending.startX);
  }

  function finishSwipeGesture(canceled) {
    const swipe = activeSwipe;
    if (!swipe) return;
    activeSwipe = null;
    suppressClickUntil = Date.now() + 320;
    const row = swipe.row;
    row.classList.remove('swiping');
    if (!canceled && swipe.currentX <= -SWIPE_DIRECT_WIDTH) {
      row.style.transform = '';
      deleteArchivedTask(swipe.taskId);
      return;
    }
    const pulledBackFromOpen = swipe.fromOpen && swipe.currentX > swipe.baseX + 6;
    if (!canceled && !pulledBackFromOpen && swipe.currentX <= -SWIPE_ACTION_WIDTH / 2) {
      setSwipeOpen(row, swipe.taskId);
    } else {
      row.classList.remove('swipe-open');
      row.style.transform = '';
      const wrap = row.closest('.archive-swipe');
      if (wrap) {
        wrap.classList.remove('swipe-revealed');
        const action = wrap.querySelector('.swipe-delete-action');
        const btn = wrap.querySelector('.swipe-delete-btn');
        if (action) action.setAttribute('aria-hidden', 'true');
        if (btn) btn.tabIndex = -1;
      }
    }
  }

  function deleteArchivedTask(id) {
    const index = state.tasks.findIndex((t) => t.id === id);
    if (index < 0) return;
    const task = state.tasks[index];
    if (!task.done) return;
    closeOpenSwipe();
    pendingSwipe = null;
    activeSwipe = null;
    state.tasks.splice(index, 1);
    const freshQuads = [];
    for (let q = 1; q <= 4; q += 1) {
      if (state.freshDone[q].has(id)) {
        freshQuads.push(q);
        state.freshDone[q].delete(id);
      }
    }
    persist();
    renderBoard({ animate: false });
    renderArchive();
    showToast('已删除「' + shortTitle(task.title) + '」', 5000, {
      label: '撤销',
      onClick: () => {
        if (state.tasks.some((t) => t.id === task.id)) return;
        state.tasks.splice(Math.min(index, state.tasks.length), 0, task);
        freshQuads.forEach((q) => state.freshDone[q].add(task.id));
        persist();
        renderBoard({ animate: false });
        renderArchive();
      }
    });
  }

  function updateArchiveA11y() {
    const desktop = isDesktop();
    if (desktop) {
      const shown = isWide() || state.sidebarOpen;
      dom.archivePanel.classList.remove('open');
      dom.archivePanel.inert = !shown;
      dom.archivePanel.setAttribute('aria-hidden', shown ? 'false' : 'true');
      dom.archiveBtn.setAttribute('aria-expanded', shown ? 'true' : 'false');
    } else {
      dom.archivePanel.inert = !state.archiveOpen;
      dom.archivePanel.setAttribute('aria-hidden', state.archiveOpen ? 'false' : 'true');
      dom.archiveBtn.setAttribute('aria-expanded', state.archiveOpen ? 'true' : 'false');
    }
  }

  function updateBoardPresentation() {
    const mobile = isMobile();
    const hasEditor = state.editorOpen;
    const detail = state.detailOpen;
    if (!mobile) {
      dom.app.classList.remove('archive-sheet-open');
      dom.board.style.transform = '';
      dom.board.style.opacity = '';
      return;
    }

    const squeeze = state.archiveOpen && !hasEditor && !archiveDimmed && state.focused === 0;
    dom.app.classList.toggle('archive-sheet-open', squeeze);

    let scale = 1;
    let opacity = 1;
    if (state.archiveOpen) {
      if (hasEditor) {
        if (detail) {
          scale = 0.985;
          opacity = 0.62;
        } else {
          scale = 0.975;
          opacity = 0.42;
        }
      } else if (archiveDimmed) {
        scale = 0.985;
        opacity = 0.68;
      }
    } else if (hasEditor) {
      if (detail) {
        scale = 0.985;
        opacity = 0.62;
      } else {
        scale = 0.975;
        opacity = 0.55;
      }
    }
    dom.board.style.transform = 'scale(' + scale + ')';
    dom.board.style.opacity = String(opacity);
  }

  function openArchiveSheet() {
    if (isDesktop()) return;
    clearTimeout(archiveCleanupTimer);
    archiveCleanupTimer = 0;
    archiveQuery = '';
    dom.searchInput.value = '';
    updateSearchClear();
    state.archiveOpen = true;
    archiveDimmed = false;
    dom.archivePanel.classList.remove('sheet-dragging');
    dom.archivePanel.style.transform = '';
    dom.archivePanel.classList.add('open');
    dom.archivePanel.inert = false;
    dom.archivePanel.setAttribute('aria-hidden', 'false');
    dom.archiveBtn.setAttribute('aria-expanded', 'true');
    updateBoardPresentation();
    syncHistory();
    renderArchive();
  }

  function closeArchiveSheet() {
    if (!state.archiveOpen) return;
    if (document.activeElement === dom.searchInput) dom.searchInput.blur();
    resetSwipeState();
    state.archiveOpen = false;
    archiveDimmed = false;
    dom.archivePanel.classList.remove('open', 'sheet-dragging', 'drop-ready');
    dom.archivePanel.style.transform = '';
    dom.archivePanel.inert = true;
    dom.archivePanel.setAttribute('aria-hidden', 'true');
    dom.archiveBtn.setAttribute('aria-expanded', 'false');
    updateBoardPresentation();
    syncHistory();
    clearTimeout(archiveCleanupTimer);
    archiveCleanupTimer = window.setTimeout(() => {
      archiveCleanupTimer = 0;
      if (isMobile() && !state.archiveOpen) {
        dom.archiveScroll.innerHTML = '';
        archiveQuery = '';
        dom.searchInput.value = '';
        updateSearchClear();
        dom.archiveCount.textContent = '';
      }
    }, 480);
  }

  function toggleArchiveButton() {
    if (isDesktop()) {
      if (isWide()) return;
      state.sidebarOpen = !state.sidebarOpen;
      dom.app.classList.toggle('sidebar-open', state.sidebarOpen);
      updateArchiveA11y();
      renderArchive();
      requestAnimationFrame(layoutBoardOnly);
      return;
    }
    if (state.archiveOpen) closeArchiveSheet();
    else openArchiveSheet();
  }

  /* ══════════════════════════════════════════════════════════
     任务完成、恢复
     ══════════════════════════════════════════════════════════ */

  function toggleDone(id, source) {
    const task = findTask(id);
    if (!task) return;
    if (!task.done) {
      task.done = true;
      task.completedAt = Date.now();
      if (!isDesktop() && state.focused !== 0 && state.focused === task.quadrant) {
        state.freshDone[task.quadrant].add(task.id);
      }
      persist();
      renderBoard({ animate: false });
      renderArchive();
      return;
    }

    const prevQ = task.quadrant;
    task.done = false;
    task.completedAt = null;
    for (let q = 1; q <= 4; q += 1) state.freshDone[q].delete(task.id);
    persist();
    renderBoard({ animate: false });
    renderArchive();
    const archiveVisible = state.archiveOpen || (isDesktop() && (isWide() || state.sidebarOpen));
    if (source === 'archive' && archiveVisible) {
      showToast('已恢复到「' + QUADS[prevQ].name + '」', 4000, {
        label: '撤销',
        onClick: () => {
          const cur = findTask(id);
          if (!cur) return;
          cur.done = true;
          cur.completedAt = Date.now();
          if (!isDesktop() && state.focused !== 0 && state.focused === cur.quadrant) {
            state.freshDone[cur.quadrant].add(cur.id);
          }
          persist();
          renderBoard({ animate: false });
          renderArchive();
        }
      });
    }
  }

  function quickAdd(q) {
    const card = qcards[q - 1];
    const input = card.querySelector('.q-input');
    if (!input) return;
    const title = input.value.trim();
    if (!title) {
      input.focus({ preventScroll: true });
      return;
    }
    const used = new Set(state.tasks.map((t) => t.id));
    const task = {
      id: uniqueId(used),
      title,
      quadrant: q,
      done: false,
      remark: '',
      createdAt: Date.now(),
      updatedAt: null,
      completedAt: null
    };
    state.tasks.unshift(task);
    persist();
    // 原地插入新行：不替换快速添加条，软键盘和输入焦点可以保持不中断。
    const scrollEl = card.querySelector('.f-scroll');
    if (scrollEl) {
      const empty = scrollEl.querySelector('.quad-empty');
      if (empty) empty.remove();
      scrollEl.insertAdjacentHTML('afterbegin', taskRowHTML(task, false, false));
      scrollEl.scrollTop = 0;
    }
    input.value = '';
    const quick = card.querySelector('.f-quick');
    if (quick) quick.classList.remove('has-text');
    input.focus({ preventScroll: true });
    try { input.setSelectionRange(0, 0); } catch (_) { /* ignore */ }
  }

  /* ══════════════════════════════════════════════════════════
     编辑卡片 / 详情：布局、动画、操作
     ══════════════════════════════════════════════════════════ */

  function getSafeArea() {
    const cs = getComputedStyle(dom.safeProbe);
    return {
      top: parseFloat(cs.paddingTop) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0
    };
  }

  function viewportInfo() {
    const vv = window.visualViewport;
    const mobile = isMobile();
    return {
      width: window.innerWidth,
      height: vv && mobile ? vv.height : window.innerHeight,
      visualTop: mobile && vv ? vv.offsetTop : 0
    };
  }

  function syncAppHeight() {
    const vv = window.visualViewport;
    const h = vv && vv.height ? vv.height : window.innerHeight;
    dom.app.style.setProperty('--app-height', Math.round(h * 100) / 100 + 'px');
  }

  function buildEdQuads() {
    let html = '';
    for (let q = 1; q <= 4; q += 1) {
      html += '<button class="ed-quad q' + q + '" type="button" data-q="' + q + '" aria-pressed="false">' +
        '<span class="quad-dot"></span><span>' + QUADS[q].name + '</span></button>';
    }
    dom.edQuads.innerHTML = html;
  }

  function syncEditorUI() {
    const detail = Boolean(state.detailOpen);
    dom.editorCard.classList.toggle('is-detail', detail);
    dom.editorHeading.textContent = detail ? '任务详情' : (state.editingId ? '编辑任务' : '新任务');
    dom.edTitle.readOnly = detail;
    dom.edRemark.readOnly = detail;
    dom.edTitle.tabIndex = detail ? -1 : 0;
    dom.edRemark.tabIndex = detail ? -1 : 0;
    dom.edRemark.placeholder = detail ? '无备注' : '补充说明（可选）';
    Array.from(dom.edQuads.children).forEach((btn) => {
      const selected = Number(btn.dataset.q) === state.editorQ;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.setAttribute('aria-disabled', detail ? 'true' : 'false');
      btn.tabIndex = detail ? -1 : 0;
      btn.disabled = detail;
    });
    dom.edQuadNote.textContent = QUADS[state.editorQ].note;
    dom.edDelete.hidden = detail || !state.editingId;
    dom.edCancel.hidden = detail;
    dom.edSave.hidden = detail;
    dom.edSave.textContent = '保存';
    dom.edSave.disabled = detail || dom.edTitle.value.trim().length === 0;
    dom.edTime.hidden = !detail;
    if (detail) {
      const task = findTask(state.detailId);
      dom.edTime.textContent = task ? detailTimeText(task) : '';
    } else {
      dom.edTime.textContent = '';
    }
  }

  function computeEditorLayout() {
    const mobile = isMobile();
    const appRect = dom.app.getBoundingClientRect();
    const vp = viewportInfo();
    const H = vp.height;
    const safe = getSafeArea();
    const width = mobile
      ? Math.max(120, appRect.width - 14)
      : Math.min(500, appRect.width - 48);

    dom.editorCard.style.width = width + 'px';

    const cs = getComputedStyle(dom.edRemark);
    let lineH = parseFloat(cs.lineHeight);
    if (!Number.isFinite(lineH)) lineH = (parseFloat(cs.fontSize) || 12.5) * 1.5;
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const minRem = REMARK_MIN_LINES * lineH + padY;
    const maxRem = REMARK_MAX_LINES * lineH + padY;

    const prevContentH = dom.editorContent.style.height;
    dom.editorContent.style.height = 'auto';
    dom.edRemark.style.height = minRem + 'px';
    dom.editorCard.style.height = 'auto';
    const minCardH = dom.editorCard.offsetHeight;
    const fixed = Math.max(0, minCardH - minRem);
    const contentH = Math.min(maxRem, Math.max(minRem, dom.edRemark.scrollHeight));
    dom.editorContent.style.height = prevContentH;

    let left;
    let top;
    let remarkH;
    let height;
    if (mobile) {
      const defaultX = appRect.left + 7;
      const defaultY = appRect.top + safe.top + 8 + vp.visualTop;
      left = editorPos ? editorPos.left : defaultX;
      top = editorPos ? editorPos.top : defaultY;
      left = clamp(left, appRect.left, Math.max(appRect.left, appRect.right - width));
      const minTop = appRect.top + safe.top + vp.visualTop;
      const bottom = vp.visualTop + H - safe.bottom;
      const maxTop = bottom - 8 - minCardH;
      top = clamp(top, minTop, Math.max(minTop, maxTop));
      const maxAvail = Math.max(0, bottom - 8 - top);
      const allowedRem = Math.max(0, Math.min(maxRem, maxAvail - fixed));
      remarkH = Math.min(Math.max(minRem, contentH), allowedRem);
      height = Math.min(maxAvail, fixed + remarkH);
    } else {
      const maxAvail = Math.max(0, H - 24);
      const allowedRem = Math.max(0, Math.min(maxRem, maxAvail - fixed));
      remarkH = Math.min(Math.max(minRem, contentH), allowedRem);
      height = Math.min(maxAvail, fixed + remarkH);
      const defaultX = appRect.left + (appRect.width - width) / 2;
      // 桌面端默认比精确居中再上移一些，给键盘与底部留出呼吸空间。
      const defaultY = appRect.top + Math.max(12, Math.round((H - height) / 2) - EDITOR_DESKTOP_LIFT);
      left = editorPos ? editorPos.left : defaultX;
      top = editorPos ? editorPos.top : defaultY;
      left = clamp(left, appRect.left, Math.max(appRect.left, appRect.right - width));
      top = clamp(top, appRect.top, Math.max(appRect.top, appRect.top + H - height));
    }
    return { left, top, width, height, remarkH };
  }

  function applyEditorLayout(layout) {
    dom.editorCard.style.left = layout.left + 'px';
    dom.editorCard.style.top = layout.top + 'px';
    dom.editorCard.style.width = layout.width + 'px';
    dom.editorCard.style.height = layout.height + 'px';
    dom.edRemark.style.height = layout.remarkH + 'px';
  }

  function cancelLayoutAnim() {
    if (layoutAnimRaf) cancelAnimationFrame(layoutAnimRaf);
    layoutAnimRaf = 0;
  }

  function layoutEditor(animate) {
    if (!state.editorOpen || editorClosing) return null;
    const card = dom.editorCard;
    const oldLayout = {
      left: parseFloat(card.style.left) || 0,
      top: parseFloat(card.style.top) || 0,
      width: parseFloat(card.style.width) || card.offsetWidth,
      height: parseFloat(card.style.height) || card.offsetHeight,
      remarkH: parseFloat(dom.edRemark.style.height) || dom.edRemark.offsetHeight
    };
    const hadBox = Boolean(card.style.height);
    const target = computeEditorLayout();
    if (!animate || !hadBox || !oldLayout.height) {
      cancelLayoutAnim();
      applyEditorLayout(target);
    } else {
      cancelLayoutAnim();
      applyEditorLayout(oldLayout);
      const start = performance.now();
      const duration = 160;
      const frame = (now) => {
        const p = Math.min(1, (now - start) / duration);
        const e = easeOutCubic(p);
        applyEditorLayout({
          left: oldLayout.left + (target.left - oldLayout.left) * e,
          top: oldLayout.top + (target.top - oldLayout.top) * e,
          width: oldLayout.width + (target.width - oldLayout.width) * e,
          height: oldLayout.height + (target.height - oldLayout.height) * e,
          remarkH: oldLayout.remarkH + (target.remarkH - oldLayout.remarkH) * e
        });
        if (p < 1) {
          layoutAnimRaf = requestAnimationFrame(frame);
        } else {
          layoutAnimRaf = 0;
          applyEditorLayout(target);
        }
      };
      layoutAnimRaf = requestAnimationFrame(frame);
    }
    if (editorPos) {
      editorPos.left = target.left;
      editorPos.top = target.top;
    }
    return target;
  }

  function resetEditorTransform() {
    dom.editorCard.style.transform = '';
    dom.editorCard.style.opacity = '';
    dom.editorContent.style.opacity = '';
    dom.editorScrim.style.opacity = '';
  }

  function stopEditorAnim() {
    if (editorAnim) cancelAnimationFrame(editorAnim.raf);
    editorAnim = null;
    resetEditorTransform();
  }

  function runEditorAnim(duration, onFrame, onDone) {
    if (editorAnim) cancelAnimationFrame(editorAnim.raf);
    const start = performance.now();
    const frame = (now) => {
      const p = Math.min(1, (now - start) / duration);
      onFrame(p);
      if (p < 1) {
        editorAnim = { raf: requestAnimationFrame(frame) };
      } else {
        editorAnim = null;
        if (onDone) onDone();
      }
    };
    editorAnim = { raf: requestAnimationFrame(frame) };
  }

  function plainRect(rect) {
    if (!rect) return null;
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };
  }

  function startEditorOpenAnimation() {
    const card = dom.editorCard;
    const distance = isDesktop() ? 26 : 30;
    // 卡片保持最终尺寸，只从下方淡入并上移到目标位置。
    card.style.transform = 'translate3d(0, ' + distance + 'px, 0)';
    card.style.opacity = '0';
    dom.editorContent.style.opacity = '0';
    dom.editorScrim.style.opacity = '0';
    runEditorAnim(EDITOR_OPEN_MS, (p) => {
      const e = easeOutCubic(p);
      card.style.transform = 'translate3d(0, ' + (distance * (1 - e)) + 'px, 0)';
      card.style.opacity = String(Math.min(1, p * 1.25));
      dom.editorContent.style.opacity = String(e);
      dom.editorScrim.style.opacity = String(Math.min(1, p * 1.25));
    }, () => {
      resetEditorTransform();
    });
  }

  function openEditorSession(detail, task, newQuadrant, originRect) {
    if (state.editorOpen || editorClosing || state.importOpen) return;
    clearTimeout(toastTimer);
    const origin = plainRect(originRect);
    state.editorOpen = true;
    state.detailOpen = Boolean(detail);
    state.detailId = detail && task ? task.id : null;
    state.editingId = task ? task.id : null;
    state.editorQ = task ? task.quadrant : newQuadrant;
    state.editorOrigin = origin;
    dom.edTitle.value = task ? task.title : '';
    dom.edRemark.value = task ? task.remark : '';
    dom.editorLayer.hidden = false;
    syncEditorUI();
    updateBoardPresentation();
    syncHistory();
    layoutEditor(false);
    startEditorOpenAnimation();
    if (detail) {
      if (document.activeElement && dom.editorLayer.contains(document.activeElement)) {
        document.activeElement.blur();
      }
    } else {
      dom.edTitle.focus({ preventScroll: true });
      const len = dom.edTitle.value.length;
      try { dom.edTitle.setSelectionRange(len, len); } catch (_) { /* ignore */ }
      layoutEditor(false);
    }
    if (isMobile() && state.archiveOpen) archiveDimmed = false;
  }

  function openNewTaskEditor(q, originRect) {
    if (state.editorOpen || editorClosing || state.importOpen) return;
    if (isMobile() && state.archiveOpen) return;
    openEditorSession(false, null, q, originRect);
  }

  function openTaskEditor(id, originRect) {
    if (state.editorOpen || editorClosing || state.importOpen) return;
    const task = findTask(id);
    if (!task) return;
    if (task.done) openTaskDetail(id, originRect);
    else openEditorSession(false, task, task.quadrant, originRect);
  }

  function openTaskDetail(id, originRect) {
    if (state.editorOpen || editorClosing || state.importOpen) return;
    const task = findTask(id);
    if (!task) return;
    openEditorSession(true, task, task.quadrant, originRect);
  }

  function closeEditor() {
    if (!state.editorOpen || editorClosing) return;
    stopEditorAnim();
    cancelLayoutAnim();
    editorClosing = true;
    if (isMobile() && state.archiveOpen) archiveDimmed = true;
    state.editorOpen = false;
    state.detailOpen = false;
    state.detailId = null;
    state.editingId = null;
    updateBoardPresentation();
    syncHistory();
    renderArchive();
    const distance = isDesktop() ? 18 : 24;
    runEditorAnim(EDITOR_CLOSE_MS, (p) => {
      const e = easeOutCubic(p);
      dom.editorCard.style.transform = 'translate3d(0, ' + (distance * e) + 'px, 0)';
      dom.editorCard.style.opacity = String(1 - p);
      dom.editorContent.style.opacity = String(1 - e);
      dom.editorScrim.style.opacity = String(1 - p);
    }, () => {
      dom.editorLayer.hidden = true;
      resetEditorTransform();
      editorClosing = false;
      state.editorOrigin = null;
      dom.editorCard.classList.remove('is-detail');
      if (document.activeElement && dom.editorLayer.contains(document.activeElement)) {
        document.activeElement.blur();
      }
    });
  }

  function saveEditor() {
    if (!state.editorOpen || editorClosing) return;
    if (state.detailOpen) return;
    const title = dom.edTitle.value.trim();
    if (!title) {
      dom.edTitle.focus({ preventScroll: true });
      return;
    }
    const remark = dom.edRemark.value.replace(/\s+$/, '');
    const targetQ = state.editorQ;
    const now = Date.now();
    let saved = false;

    if (state.editingId) {
      const task = findTask(state.editingId);
      if (task) {
        const changed = task.title !== title || task.remark !== remark || task.quadrant !== targetQ;
        if (changed) {
          const quadChanged = task.quadrant !== targetQ;
          task.title = title;
          task.remark = remark;
          task.updatedAt = now;
          if (quadChanged) {
            const oldIndex = state.tasks.indexOf(task);
            if (oldIndex >= 0) state.tasks.splice(oldIndex, 1);
            task.quadrant = targetQ;
            state.tasks.unshift(task);
            for (let q = 1; q <= 4; q += 1) state.freshDone[q].delete(task.id);
          }
          saved = true;
        }
      }
    } else {
      const used = new Set(state.tasks.map((t) => t.id));
      state.tasks.unshift({
        id: uniqueId(used),
        title,
        quadrant: targetQ,
        done: false,
        remark,
        createdAt: now,
        updatedAt: null,
        completedAt: null
      });
      saved = true;
    }

    if (saved) {
      persist();
      renderBoard({ animate: false });
      renderArchive();
    }
    closeEditor();
    if (isMobile() && state.focused !== targetQ) {
      setFocused(targetQ, { animate: true });
    }
  }

  function deleteCurrentTask() {
    if (!state.editorOpen || editorClosing || state.detailOpen) return;
    const id = state.editingId;
    const index = state.tasks.findIndex((t) => t.id === id);
    if (index < 0) {
      closeEditor();
      return;
    }
    const task = state.tasks[index];
    state.tasks.splice(index, 1);
    const freshQuads = [];
    for (let q = 1; q <= 4; q += 1) {
      if (state.freshDone[q].has(id)) {
        freshQuads.push(q);
        state.freshDone[q].delete(id);
      }
    }
    persist();
    renderBoard({ animate: false });
    renderArchive();
    closeEditor();
    showToast('已删除「' + shortTitle(task.title) + '」', 5000, {
      label: '撤销',
      onClick: () => {
        if (state.tasks.some((t) => t.id === task.id)) return;
        state.tasks.splice(Math.min(index, state.tasks.length), 0, task);
        freshQuads.forEach((q) => state.freshDone[q].add(task.id));
        persist();
        renderBoard({ animate: false });
        renderArchive();
      }
    });
  }

  /* ══════════════════════════════════════════════════════════
     导入 / 导出
     ══════════════════════════════════════════════════════════ */

  function exportBackup() {
    if (state.editorOpen || editorClosing || state.importOpen) return;
    const now = new Date();
    const fileName = '高效清单-备份-' + now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()) + '.json';
    const content = JSON.stringify({ app: '高效清单', version: 2, tasks: state.tasks }, null, 2);
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    // 等浏览器真正接管下载后再清理临时链接，避免较慢的磁盘或安全扫描取消下载。
    window.setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 30000);
    showToast('已导出 ' + state.tasks.length + ' 项任务', 3000);
  }

  function triggerImportPicker() {
    if (state.editorOpen || editorClosing || state.importOpen) return;
    dom.importFile.value = '';
    dom.importFile.click();
  }

  async function handleImportFile(file) {
    if (!file) return;
    let text;
    try {
      text = await file.text();
    } catch (_) {
      showToast('导入失败：无法读取文件', 4000);
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      showToast('导入失败：文件不是有效的 JSON', 4000);
      return;
    }
    let raw = null;
    if (Array.isArray(parsed)) raw = parsed;
    else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.tasks)) raw = parsed.tasks;
    if (!raw) {
      showToast('导入失败：备份里没有可用的任务', 4000);
      return;
    }
    const cleaned = sanitizeTasks(raw);
    if (!cleaned.length) {
      showToast('导入失败：备份里没有可用的任务', 4000);
      return;
    }
    openImportDialog(file.name, cleaned);
  }

  function layoutImportCard() {
    if (!state.importOpen) return;
    const vp = viewportInfo();
    const W = vp.width;
    const H = vp.height;
    const card = dom.importCard;
    card.style.left = '0px';
    card.style.top = '0px';
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const left = Math.round((W - w) / 2);
    const top = Math.max(12, Math.round((H - h) / 2) - 12);
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  function openImportDialog(fileName, tasks) {
    if (state.editorOpen || editorClosing || state.importOpen) return;
    pendingImport = { fileName, tasks: cloneTasks(tasks) };
    state.importOpen = true;
    dom.importFileName.textContent = fileName;
    const doneCount = tasks.filter((t) => t.done).length;
    dom.importCount.textContent = '共 ' + tasks.length + ' 项任务 · 待办 ' + (tasks.length - doneCount) + ' · 已完成 ' + doneCount;
    dom.importLayer.hidden = false;
    layoutImportCard();
    syncHistory();
  }

  function closeImport() {
    if (!state.importOpen) return;
    state.importOpen = false;
    pendingImport = null;
    dom.importLayer.hidden = true;
    dom.importFile.value = '';
    syncHistory();
  }

  function mergeImport() {
    if (!state.importOpen || !pendingImport) return;
    const snapshot = cloneTasks(state.tasks);
    const ids = new Set(state.tasks.map((t) => t.id));
    const additions = [];
    pendingImport.tasks.forEach((t) => {
      if (ids.has(t.id)) return;
      ids.add(t.id);
      additions.push({
        id: t.id, title: t.title, quadrant: t.quadrant, done: t.done,
        remark: t.remark, createdAt: t.createdAt, updatedAt: t.updatedAt, completedAt: t.completedAt
      });
    });
    if (!additions.length) {
      closeImport();
      showToast('没有需要补充的新任务', 3000);
      return;
    }
    state.tasks.push(...additions);
    persist();
    renderBoard({ animate: false });
    renderArchive();
    closeImport();
    showToast('已合并导入 ' + additions.length + ' 项任务', 6000, {
      label: '撤销',
      onClick: () => {
        state.tasks = cloneTasks(snapshot);
        clearFreshDone();
        persist();
        renderBoard({ animate: false });
        renderArchive();
      }
    });
  }

  function replaceImport() {
    if (!state.importOpen || !pendingImport) return;
    const snapshot = cloneTasks(state.tasks);
    const incoming = cloneTasks(pendingImport.tasks);
    state.tasks = incoming;
    clearFreshDone();
    persist();
    renderBoard({ animate: false });
    renderArchive();
    closeImport();
    showToast('已覆盖导入 ' + incoming.length + ' 项任务', 6000, {
      label: '撤销',
      onClick: () => {
        state.tasks = cloneTasks(snapshot);
        clearFreshDone();
        persist();
        renderBoard({ animate: false });
        renderArchive();
      }
    });
  }

  /* ══════════════════════════════════════════════════════════
     拖拽整理（Pointer Events）
     ══════════════════════════════════════════════════════════ */

  function clearDropFeedback() {
    qcards.forEach((c) => c.classList.remove('drop-target'));
    dom.archivePanel.classList.remove('drop-ready');
    dom.archiveBtn.classList.remove('drop-ready');
    if (activeDrag) {
      if (activeDrag.dropLine) {
        activeDrag.dropLine.remove();
        activeDrag.dropLine = null;
      }
      if (activeDrag.ghost) activeDrag.ghost.classList.remove('over-archive');
    }
  }

  function pendingRowsForSort(q) {
    const card = qcards[q - 1];
    return Array.from(card.querySelectorAll('.f-scroll .task-row.pending:not(.dragging)'));
  }

  function computeSortIndex(q, pointerY) {
    const rows = pendingRowsForSort(q);
    let index = rows.length;
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i].getBoundingClientRect();
      if (pointerY < r.top + r.height / 2) {
        index = i;
        break;
      }
    }
    return { index, rows };
  }

  function placeDropLine(q, rows, index) {
    const card = qcards[q - 1];
    const cardRect = card.getBoundingClientRect();
    const scrollEl = card.querySelector('.f-scroll');
    if (!activeDrag || !scrollEl) return;
    let boundary;
    let leftBase;
    let widthBase;
    if (rows.length) {
      const first = rows[0].getBoundingClientRect();
      leftBase = first.left;
      widthBase = first.width;
      boundary = index < rows.length ? rows[index].getBoundingClientRect().top : rows[rows.length - 1].getBoundingClientRect().bottom;
    } else {
      const sr = scrollEl.getBoundingClientRect();
      leftBase = sr.left + 2;
      widthBase = Math.max(0, sr.width - 4);
      boundary = sr.top + 7;
    }
    let line = activeDrag.dropLine;
    if (!line) {
      line = document.createElement('div');
      line.className = 'drop-line';
      activeDrag.dropLine = line;
    }
    if (line.parentNode !== card) card.appendChild(line);
    line.style.left = (leftBase - cardRect.left) + 'px';
    line.style.width = widthBase + 'px';
    line.style.top = (boundary - cardRect.top - 1) + 'px';
  }

  function targetFromPoint(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    return el;
  }

  function updateDropTarget(x, y) {
    const drag = activeDrag;
    if (!drag) return;
    clearDropFeedback();
    drag.drop = null;
    const el = targetFromPoint(x, y);
    if (!el) return;

    if (drag.source === 'archive') {
      if (isDesktop()) {
        const qc = el.closest('.qcard.full');
        if (qc) {
          const q = Number(qc.dataset.q);
          qc.classList.add('drop-target');
          drag.drop = { type: 'restore', q };
        }
      }
      return;
    }

    if (drag.mobile) {
      const qc = el.closest('.qcard');
      if (!qc) return;
      const q = Number(qc.dataset.q);
      if (qc.classList.contains('focus')) {
        const info = computeSortIndex(q, y);
        placeDropLine(q, info.rows, info.index);
        drag.drop = { type: 'sort', q, index: info.index };
      } else if (qc.classList.contains('peek')) {
        qc.classList.add('drop-target');
        drag.drop = { type: 'move', q };
      }
      return;
    }

    // 桌面端：归还是最高优先级目标
    const inPanel = Boolean(el.closest('#archivePanel'));
    const inPill = Boolean(el.closest('#archiveBtn'));
    const panelOpen = !dom.archivePanel.inert && dom.archivePanel.getBoundingClientRect().width > 20;
    const pillAvailable = !isWide() && !state.sidebarOpen && dom.archiveBtn.getBoundingClientRect().width > 0;
    if ((inPanel && panelOpen) || (inPill && pillAvailable)) {
      if (inPanel && panelOpen) dom.archivePanel.classList.add('drop-ready');
      else dom.archiveBtn.classList.add('drop-ready');
      drag.ghost.classList.add('over-archive');
      drag.drop = { type: 'archive' };
      return;
    }

    const qc = el.closest('.qcard.full');
    if (!qc) return;
    const q = Number(qc.dataset.q);
    if (q === drag.sourceQ) {
      const info = computeSortIndex(q, y);
      placeDropLine(q, info.rows, info.index);
      drag.drop = { type: 'sort', q, index: info.index };
    } else {
      qc.classList.add('drop-target');
      drag.drop = { type: 'move', q };
    }
  }

  function updateGhost(x, y) {
    if (!activeDrag || !activeDrag.ghost) return;
    const maxX = Math.max(4, window.innerWidth - activeDrag.ghostW - 4);
    const maxY = Math.max(4, window.innerHeight - activeDrag.ghostH - 4);
    const gx = clamp(x - activeDrag.offsetX, 4, maxX);
    const gy = clamp(y - activeDrag.offsetY, 4, maxY);
    // 只走合成层平移，并限制在视口内，避免宽行拖向边缘时虚影“掉队”或被裁掉。
    activeDrag.ghost.style.transform = 'translate3d(' + gx + 'px, ' + gy + 'px, 0) rotate(-1.2deg)';
  }

  function startDrag(p, x, y) {
    if (pendingDrag === p) pendingDrag = null;
    clearTimeout(p.timer);
    const row = p.row;
    if (!row || !row.isConnected) return;
    const rect = row.getBoundingClientRect();
    const ghost = row.cloneNode(true);
    ghost.classList.remove('dragging');
    ghost.classList.add('drag-ghost');
    ghost.removeAttribute('data-task-id');
    ghost.removeAttribute('role');
    ghost.setAttribute('aria-hidden', 'true');
    Array.from(ghost.querySelectorAll('button')).forEach((b) => {
      b.tabIndex = -1;
      b.setAttribute('aria-hidden', 'true');
    });
    ghost.style.width = rect.width + 'px';
    ghost.style.height = rect.height + 'px';
    ghost.style.left = '0px';
    ghost.style.top = '0px';
    ghost.style.transform = '';
    dom.dragLayer.appendChild(ghost);
    row.classList.add('dragging');
    activeDrag = {
      pointerId: p.pointerId,
      taskId: p.taskId,
      source: p.source,
      sourceQ: p.sourceQ,
      mobile: p.mobile,
      row,
      ghost,
      ghostW: rect.width,
      ghostH: rect.height,
      offsetX: p.startX - rect.left,
      offsetY: p.startY - rect.top,
      lastX: x,
      lastY: y,
      targetDirty: true,
      drop: null,
      dropLine: null,
      scrollEl: p.mobile && p.source === 'board' ? row.closest('.f-scroll') : null,
      raf: 0
    };
    document.body.classList.add('drag-active');
    dragTouchHandler = (ev) => {
      if (activeDrag) ev.preventDefault();
    };
    window.addEventListener('touchmove', dragTouchHandler, { passive: false });
    updateGhost(x, y);
    const dragRef = activeDrag;
    const loop = () => {
      if (activeDrag !== dragRef) return;
      if (dragRef.mobile && dragRef.scrollEl) {
        const sc = dragRef.scrollEl;
        const sr = sc.getBoundingClientRect();
        let delta = 0;
        if (dragRef.lastY >= sr.top - 16 && dragRef.lastY <= sr.bottom + 16) {
          if (dragRef.lastY < sr.top + 30) delta = -8;
          else if (dragRef.lastY > sr.bottom - 30) delta = 8;
        }
        if (delta) {
          const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
          const prev = sc.scrollTop;
          sc.scrollTop = clamp(prev + delta, 0, maxScroll);
          if (sc.scrollTop !== prev) dragRef.targetDirty = true;
        }
      }
      if (dragRef.targetDirty) {
        dragRef.targetDirty = false;
        updateDropTarget(dragRef.lastX, dragRef.lastY);
      }
      dragRef.raf = requestAnimationFrame(loop);
    };
    dragRef.raf = requestAnimationFrame(loop);
  }

  function cleanupDrag() {
    if (pendingDrag) clearTimeout(pendingDrag.timer);
    pendingDrag = null;
    if (dragTouchHandler) {
      window.removeEventListener('touchmove', dragTouchHandler, { passive: false });
      dragTouchHandler = null;
    }
    const drag = activeDrag;
    if (drag) {
      cancelAnimationFrame(drag.raf);
      if (drag.ghost) drag.ghost.remove();
      if (drag.row) drag.row.classList.remove('dragging');
      if (drag.dropLine) drag.dropLine.remove();
    }
    activeDrag = null;
    qcards.forEach((c) => c.classList.remove('drop-target'));
    dom.archivePanel.classList.remove('drop-ready');
    dom.archiveBtn.classList.remove('drop-ready');
    dom.dragLayer.innerHTML = '';
    document.body.classList.remove('drag-active');
  }

  function applyDrop(drag, drop) {
    if (!drag || !drop) return;
    const id = drag.taskId;
    const index = state.tasks.findIndex((t) => t.id === id);
    if (index < 0) return;
    const task = state.tasks[index];

    if (drag.source === 'archive') {
      if (drop.type !== 'restore') return;
      state.tasks.splice(index, 1);
      task.done = false;
      task.completedAt = null;
      task.quadrant = drop.q;
      task.updatedAt = Date.now();
      state.tasks.unshift(task);
      for (let q = 1; q <= 4; q += 1) state.freshDone[q].delete(id);
      persist();
      renderBoard({ animate: false });
      renderArchive();
      return;
    }

    if (drop.type === 'archive') {
      task.done = true;
      task.completedAt = Date.now();
      for (let q = 1; q <= 4; q += 1) state.freshDone[q].delete(id);
      if (isDesktop() && !isWide() && !state.sidebarOpen) {
        state.sidebarOpen = true;
        dom.app.classList.add('sidebar-open');
        updateArchiveA11y();
      }
      persist();
      renderBoard({ animate: false });
      renderArchive();
      return;
    }

    if (drop.type === 'sort') {
      const q = task.quadrant;
      const pending = pendingInQuad(q);
      const ids = pending.map((t) => t.id);
      const others = ids.filter((x) => x !== id);
      const target = clamp(drop.index, 0, others.length);
      others.splice(target, 0, id);
      let same = others.length === ids.length;
      if (same) {
        for (let i = 0; i < ids.length; i += 1) {
          if (ids[i] !== others[i]) { same = false; break; }
        }
      }
      if (same) return;
      const byId = new Map(pending.map((t) => [t.id, t]));
      let k = 0;
      for (let i = 0; i < state.tasks.length; i += 1) {
        const t = state.tasks[i];
        if (t.quadrant === q && !t.done) {
          state.tasks[i] = byId.get(others[k]);
          k += 1;
        }
      }
      persist();
      renderBoard({ animate: false });
      renderArchive();
      return;
    }

    if (drop.type === 'move') {
      state.tasks.splice(index, 1);
      task.quadrant = drop.q;
      task.updatedAt = Date.now();
      state.tasks.unshift(task);
      for (let q = 1; q <= 4; q += 1) state.freshDone[q].delete(id);
      persist();
      if (drag.mobile) {
        setFocused(drop.q, { animate: true });
      } else {
        renderBoard({ animate: false });
        renderArchive();
      }
    }
  }

  function beginPendingDrag(e, source, row) {
    const mobile = isMobile();
    const p = {
      pointerId: e.pointerId,
      taskId: row.dataset.taskId,
      source,
      sourceQ: Number(row.dataset.q),
      row,
      mobile,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      timer: 0
    };
    try { row.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    pendingDrag = p;
    if (mobile) {
      p.timer = window.setTimeout(() => {
        if (pendingDrag === p && !activeDrag) startDrag(p, p.lastX, p.lastY);
      }, 300);
    }
  }

  function onBoardPointerDown(e) {
    if (activeDrag || pendingDrag || state.editorOpen || editorClosing || state.importOpen) return;
    if (isMobile() && state.archiveOpen) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('button, input, .f-quick')) return;
    const row = e.target.closest('.task-row');
    if (!row || row.classList.contains('done')) return;
    const qc = row.closest('.qcard');
    if (!qc) return;
    if (isDesktop()) {
      if (!qc.classList.contains('full')) return;
    } else {
      if (!qc.classList.contains('focus') || state.focused === 0) return;
    }
    if (row.querySelector('.task-check') && e.target.closest('.task-check')) return;
    beginPendingDrag(e, 'board', row);
  }

  function onArchivePointerDown(e) {
    if (activeDrag || pendingDrag || activeSwipe || pendingSwipe || state.editorOpen || editorClosing || state.importOpen) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const row = e.target.closest('.task-row.done');
    if (!row) return;
    if (e.target.closest('.task-check, button')) return;
    beginPendingSwipe(e, row);
    if (isDesktop()) beginPendingDrag(e, 'archive', row);
  }

  function onGlobalPointerMove(e) {
    if (editorDrag && e.pointerId === editorDrag.pointerId) {
      const appRect = dom.app.getBoundingClientRect();
      const rect = dom.editorCard.getBoundingClientRect();
      const width = parseFloat(dom.editorCard.style.width) || rect.width;
      const height = parseFloat(dom.editorCard.style.height) || rect.height;
      let left = editorDrag.left + (e.clientX - editorDrag.startX);
      let top = editorDrag.top + (e.clientY - editorDrag.startY);
      left = clamp(left, appRect.left, Math.max(appRect.left, appRect.right - width));
      top = clamp(top, appRect.top, Math.max(appRect.top, appRect.bottom - height));
      dom.editorCard.style.left = left + 'px';
      dom.editorCard.style.top = top + 'px';
      editorPos = { left, top };
      e.preventDefault();
      return;
    }

    if (activeDrag && e.pointerId === activeDrag.pointerId) {
      if (e.cancelable) e.preventDefault();
      activeDrag.lastX = e.clientX;
      activeDrag.lastY = e.clientY;
      updateGhost(e.clientX, e.clientY);
      activeDrag.targetDirty = true;
      return;
    }

    if (activeSwipe && e.pointerId === activeSwipe.pointerId) {
      if (e.cancelable) e.preventDefault();
      updateSwipeTo(e.clientX - activeSwipe.startX);
      return;
    }

    if (pendingSwipe && e.pointerId === pendingSwipe.pointerId) {
      const swipe = pendingSwipe;
      const dx = e.clientX - swipe.startX;
      const dy = e.clientY - swipe.startY;
      if (Math.abs(dx) > 7 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        if (dx < 0 || swipe.baseX < 0) {
          startActiveSwipe(e);
          if (e.cancelable) e.preventDefault();
          return;
        }
        pendingSwipe = null;
        if (swipe.mobile) {
          if (pendingSheet && pendingSheet.pointerId === e.pointerId) pendingSheet = null;
          suppressClickUntil = Date.now() + 320;
          return;
        }
      } else if (Math.abs(dy) > 7) {
        // 竖向优先交给归档列表滚动或浮卡下滑，桌面端则继续判断拖回象限。
        pendingSwipe = null;
      } else {
        return;
      }
    }

    if (pendingDrag && e.pointerId === pendingDrag.pointerId) {
      const p = pendingDrag;
      p.lastX = e.clientX;
      p.lastY = e.clientY;
      const dist = Math.hypot(e.clientX - p.startX, e.clientY - p.startY);
      if (!p.mobile) {
        if (dist > 5) {
          if (pendingSwipe && pendingSwipe.pointerId === p.pointerId) pendingSwipe = null;
          startDrag(p, e.clientX, e.clientY);
        }
      } else if (dist > 8) {
        clearTimeout(p.timer);
        pendingDrag = null;
      }
      return;
    }

    if (activeSheet && e.pointerId === activeSheet.pointerId) {
      const s = activeSheet;
      const dy = e.clientY - s.startY;
      if (!s.started) {
        if (dy > 5 && Math.abs(dy) > Math.abs(e.clientX - s.startX)) {
          s.started = true;
          dom.archivePanel.classList.add('sheet-dragging');
        } else if (Math.abs(e.clientX - s.startX) > 8 || dy < -8) {
          cleanupSheetDrag();
          return;
        }
      }
      if (s.started) {
        if (e.cancelable) e.preventDefault();
        const offset = Math.max(0, dy);
        dom.archivePanel.style.transform = 'translate3d(0, ' + offset + 'px, 0)';
        const dt = e.timeStamp - s.lastTime;
        if (dt > 0 && dt < 120) s.velocity = (e.clientY - s.lastY) / dt;
        else if (dt >= 120) s.velocity = 0;
        s.lastY = e.clientY;
        s.lastTime = e.timeStamp;
        s.lastDy = offset;
      }
      return;
    }

    if (pendingSheet && e.pointerId === pendingSheet.pointerId) {
      const s = pendingSheet;
      const dy = e.clientY - s.startY;
      if (dy > 5 && Math.abs(dy) > Math.abs(e.clientX - s.startX)) {
        pendingSheet = null;
        s.started = true;
        s.lastY = e.clientY;
        s.lastTime = e.timeStamp;
        s.lastDy = dy;
        activeSheet = s;
        dom.archivePanel.classList.add('sheet-dragging');
        dom.archivePanel.style.transform = 'translate3d(0, ' + dy + 'px, 0)';
        if (e.cancelable) e.preventDefault();
      } else if (Math.abs(e.clientX - s.startX) > 8 || dy < -8) {
        pendingSheet = null;
      }
    }
  }

  function finishSheetDrag(e, canceled) {
    const s = activeSheet;
    if (!s || (e && e.pointerId !== s.pointerId)) return false;
    activeSheet = null;
    suppressClickUntil = Date.now() + 320;
    dom.archivePanel.classList.remove('sheet-dragging');
    const dy = s.lastDy || 0;
    const velocity = s.velocity || 0;
    if (!canceled && (dy > 96 || (velocity > 0.5 && dy > 24))) {
      dom.archivePanel.style.transform = 'translate3d(0, ' + dy + 'px, 0)';
      closeArchiveSheet();
      dom.archivePanel.style.transform = '';
    } else {
      dom.archivePanel.style.transform = '';
    }
    return true;
  }

  function cleanupSheetDrag() {
    if (pendingSheet) pendingSheet = null;
    if (activeSheet) {
      activeSheet = null;
      dom.archivePanel.classList.remove('sheet-dragging');
      dom.archivePanel.style.transform = '';
    }
  }

  function onArchiveSheetPointerDown(e) {
    if (isDesktop() || !state.archiveOpen || state.editorOpen || state.importOpen || editorClosing) return;
    if (activeSheet || pendingSheet || activeDrag || pendingDrag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target;
    if (target.closest('button, input')) return;
    let allowed = false;
    if (target.closest('.sheet-handle') || target.closest('.archive-heading')) allowed = true;
    else if (target.closest('#archiveScroll') && dom.archiveScroll.scrollTop <= 0) allowed = true;
    if (!allowed) return;
    const s = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastY: e.clientY,
      lastTime: e.timeStamp,
      started: false,
      lastDy: 0,
      velocity: 0
    };
    pendingSheet = s;
  }

  function onSheetTouchMoveGuard(e) {
    const sheet = activeSheet || pendingSheet;
    if (!sheet || !e.touches || !e.touches.length) return;
    const touch = e.touches[0];
    const dx = touch.clientX - sheet.startX;
    const dy = touch.clientY - sheet.startY;
    // 列表已在最顶部时，向下拖动属于收起浮卡，不让浏览器先接管为原生滚动。
    if (dy > 3 && Math.abs(dx) < Math.abs(dy)) e.preventDefault();
  }

  function onGlobalPointerUp(e) {
    if (editorDrag && e.pointerId === editorDrag.pointerId) {
      editorDrag = null;
      dom.editorCard.classList.remove('is-dragging');
      return;
    }
    if (activeSwipe && e.pointerId === activeSwipe.pointerId) {
      const canceled = e.type === 'pointercancel';
      if (!canceled && Number.isFinite(e.clientX)) {
        updateSwipeTo(e.clientX - activeSwipe.startX);
      }
      finishSwipeGesture(canceled);
      return;
    }
    if (pendingSwipe && e.pointerId === pendingSwipe.pointerId) {
      pendingSwipe = null;
    }
    if (activeDrag && e.pointerId === activeDrag.pointerId) {
      const drag = activeDrag;
      const canceled = e.type === 'pointercancel';
      if (!canceled && Number.isFinite(e.clientX)) {
        drag.lastX = e.clientX;
        drag.lastY = e.clientY;
        updateGhost(e.clientX, e.clientY);
        // 指针可能在两帧之间抬起，落点必须用最终坐标同步计算一次。
        updateDropTarget(e.clientX, e.clientY);
      }
      const drop = drag.drop;
      cleanupDrag();
      suppressClickUntil = Date.now() + 300;
      if (!canceled) applyDrop(drag, drop);
      return;
    }
    if (pendingDrag && e.pointerId === pendingDrag.pointerId) {
      clearTimeout(pendingDrag.timer);
      pendingDrag = null;
      return;
    }
    if (activeSheet && e.pointerId === activeSheet.pointerId) {
      finishSheetDrag(e, e.type === 'pointercancel');
      return;
    }
    if (pendingSheet && e.pointerId === pendingSheet.pointerId) {
      pendingSheet = null;
    }
  }

  /* ══════════════════════════════════════════════════════════
     视口变化、外部事件
     ══════════════════════════════════════════════════════════ */

  function applyViewportChange() {
    syncAppHeight();
    const desktopNow = isDesktop();
    const breakpointChanged = desktopNow !== lastViewportDesktop;
    lastViewportDesktop = desktopNow;
    if (desktopNow) {
      if (state.focused !== 0) {
        state.focused = 0;
        clearFreshDone();
      }
      if (state.archiveOpen) {
        state.archiveOpen = false;
        archiveDimmed = false;
        clearTimeout(archiveCleanupTimer);
        archiveCleanupTimer = 0;
        dom.archivePanel.classList.remove('open', 'sheet-dragging', 'drop-ready');
        dom.archivePanel.style.transform = '';
        dom.archivePanel.inert = true;
      }
      cleanupSheetDrag();
      resetSwipeState();
    }
    dom.app.classList.toggle('sidebar-open', state.sidebarOpen);
    updateBoardPresentation();
    updateArchiveA11y();
    cancelBoardAnim();
    if (breakpointChanged) {
      renderBoard({ animate: false });
      renderArchive();
    } else {
      // 仅软键盘弹收或窗口高度变化：只调整卡片几何，保留输入框和已输入内容。
      layoutBoardOnly();
    }
    if (state.editorOpen) layoutEditor(true);
    if (state.importOpen) layoutImportCard();
    syncHistory();
  }

  function scheduleViewportChange() {
    if (viewportRaf) cancelAnimationFrame(viewportRaf);
    viewportRaf = requestAnimationFrame(() => {
      viewportRaf = 0;
      applyViewportChange();
    });
  }

  function onVisualViewportChange() {
    syncAppHeight();
    scheduleViewportChange();
  }

  function onWindowResize() {
    syncAppHeight();
    scheduleViewportChange();
  }

  function onBoardResizeObserver() {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      const bw = dom.board.clientWidth;
      const bh = dom.board.clientHeight;
      if (bw === lastBoardW && bh === lastBoardH) return;
      lastBoardW = bw;
      lastBoardH = bh;
      if (boardAnim) return;
      layoutBoardOnly();
      if (state.editorOpen) layoutEditor(false);
    });
  }

  /* ══════════════════════════════════════════════════════════
     DOM 事件绑定与初始化
     ══════════════════════════════════════════════════════════ */

  function onBoardClick(e) {
    if (activeDrag || Date.now() < suppressClickUntil) return;
    if (state.editorOpen || editorClosing || state.importOpen) return;
    if (isMobile() && state.archiveOpen) return;
    const qcard = e.target.closest('.qcard');
    if (!qcard) return;
    const q = Number(qcard.dataset.q);
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      if (action === 'toggle') {
        const row = actionEl.closest('.task-row');
        if (row) toggleDone(row.dataset.taskId, 'board');
      } else if (action === 'new-task') {
        const rect = actionEl.getBoundingClientRect();
        e.stopPropagation();
        openNewTaskEditor(q, rect);
      } else if (action === 'quick-add') {
        e.stopPropagation();
        quickAdd(q);
      } else if (action === 'close-focus') {
        e.stopPropagation();
        setFocused(0, { animate: true });
      }
      return;
    }
    if (qcard.classList.contains('grid')) {
      setFocused(q, { animate: true });
      return;
    }
    if (qcard.classList.contains('peek')) {
      setFocused(q, { animate: true });
      return;
    }
    const row = e.target.closest('.task-row');
    if (row) {
      const rect = row.getBoundingClientRect();
      openTaskEditor(row.dataset.taskId, rect);
    }
  }

  function onBoardInput(e) {
    if (!e.target.classList.contains('q-input')) return;
    const quick = e.target.closest('.f-quick');
    if (quick) quick.classList.toggle('has-text', e.target.value.length > 0);
  }

  function onBoardKeyDown(e) {
    if (!e.target.classList.contains('q-input')) return;
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const quick = e.target.closest('.f-quick');
    const qcard = e.target.closest('.qcard');
    if (quick && qcard) quickAdd(Number(qcard.dataset.q));
  }

  function onArchiveClick(e) {
    if (Date.now() < suppressClickUntil) return;
    if (state.editorOpen || editorClosing || state.importOpen) return;
    const deleteBtn = e.target.closest('.swipe-delete-btn');
    if (deleteBtn) {
      e.preventDefault();
      deleteArchivedTask(deleteBtn.dataset.taskId);
      return;
    }
    const row = e.target.closest('.task-row');
    if (!row) return;
    if (openSwipe) {
      const sameOpenRow = openSwipe.taskId === row.dataset.taskId;
      closeOpenSwipe();
      if (sameOpenRow && !e.target.closest('.task-check')) return;
    }
    if (e.target.closest('.task-check')) {
      toggleDone(row.dataset.taskId, 'archive');
      return;
    }
    openTaskDetail(row.dataset.taskId, row.getBoundingClientRect());
  }

  function onTitleInput() {
    if (state.detailOpen) return;
    dom.edSave.disabled = dom.edTitle.value.trim().length === 0;
  }

  function onTitleKeyDown(e) {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    if (state.detailOpen) return;
    e.preventDefault();
    saveEditor();
  }

  function onRemarkInput() {
    if (state.detailOpen) return;
    layoutEditor(true);
  }

  function onSearchInput() {
    archiveQuery = dom.searchInput.value;
    updateSearchClear();
    renderArchive();
  }

  function onSearchKeyDown(e) {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    dom.searchInput.blur();
  }

  function onGlobalKeyDown(e) {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
    if (state.importOpen || state.editorOpen || (isMobile() && (state.archiveOpen || state.focused !== 0))) {
      e.preventDefault();
      dismissTopLayer();
    }
  }

  function onWindowClickCapture(e) {
    if (e.isTrusted && Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopImmediatePropagation();
      suppressClickUntil = 0;
    }
  }

  function onWindowPointerDownCapture() {
    // 新的指针按下代表一次新的主动操作；只吞掉拖拽松手后紧随其后的那次点击。
    if (!activeDrag && !pendingDrag && Date.now() < suppressClickUntil) {
      suppressClickUntil = 0;
    }
  }

  function onEditorHeadPointerDown(e) {
    if (!state.editorOpen || editorClosing) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('button')) return;
    const rect = dom.editorCard.getBoundingClientRect();
    editorDrag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      left: rect.left,
      top: rect.top
    };
    dom.editorCard.classList.add('is-dragging');
    e.preventDefault();
  }

  function onEditorScrimClick() {
    if (!state.editorOpen || editorClosing) return;
    if (state.detailOpen || isMobile()) closeEditor();
  }

  function onImportFileChange() {
    const file = dom.importFile.files && dom.importFile.files[0];
    dom.importFile.value = '';
    if (file) handleImportFile(file);
  }

  function onStageClickCapture(e) {
    if (isDesktop() || !state.archiveOpen) return;
    if (state.editorOpen || editorClosing || state.importOpen) return;
    if (dom.archivePanel.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    closeArchiveSheet();
  }

  function bindEvents() {
    dom.addTaskBtn.addEventListener('click', () => {
      if (!isDesktop() || state.editorOpen || editorClosing || state.importOpen) return;
      openNewTaskEditor(1, dom.addTaskBtn.getBoundingClientRect());
    });
    dom.exportBtn.addEventListener('click', exportBackup);
    dom.importBtn.addEventListener('click', triggerImportPicker);
    dom.importFile.addEventListener('change', onImportFileChange);
    dom.archiveBtn.addEventListener('click', toggleArchiveButton);

    dom.stage.addEventListener('click', onStageClickCapture, true);
    dom.board.addEventListener('click', onBoardClick);
    dom.board.addEventListener('input', onBoardInput);
    dom.board.addEventListener('keydown', onBoardKeyDown);
    dom.board.addEventListener('pointerdown', onBoardPointerDown);
    dom.archiveScroll.addEventListener('click', onArchiveClick);
    dom.archiveScroll.addEventListener('pointerdown', onArchivePointerDown);
    dom.archivePanel.addEventListener('pointerdown', onArchiveSheetPointerDown);

    dom.searchInput.addEventListener('input', onSearchInput);
    dom.searchInput.addEventListener('keydown', onSearchKeyDown);
    dom.searchClear.addEventListener('click', () => {
      dom.searchInput.value = '';
      archiveQuery = '';
      updateSearchClear();
      renderArchive();
      dom.searchInput.focus({ preventScroll: true });
    });

    dom.editorClose.addEventListener('click', closeEditor);
    dom.edCancel.addEventListener('click', closeEditor);
    dom.edSave.addEventListener('click', saveEditor);
    dom.edDelete.addEventListener('click', deleteCurrentTask);
    dom.editorScrim.addEventListener('click', onEditorScrimClick);
    dom.editorHead.addEventListener('pointerdown', onEditorHeadPointerDown);
    dom.edTitle.addEventListener('input', onTitleInput);
    dom.edTitle.addEventListener('keydown', onTitleKeyDown);
    dom.edRemark.addEventListener('input', onRemarkInput);
    dom.edQuads.addEventListener('click', (e) => {
      const btn = e.target.closest('.ed-quad');
      if (!btn || state.detailOpen || !state.editorOpen) return;
      state.editorQ = Number(btn.dataset.q);
      syncEditorUI();
    });

    dom.importClose.addEventListener('click', closeImport);
    dom.importCancel.addEventListener('click', closeImport);
    dom.importMerge.addEventListener('click', mergeImport);
    dom.importReplace.addEventListener('click', replaceImport);

    window.addEventListener('pointermove', onGlobalPointerMove, { passive: false });
    window.addEventListener('pointerup', onGlobalPointerUp);
    window.addEventListener('pointercancel', onGlobalPointerUp);
    window.addEventListener('touchmove', onSheetTouchMoveGuard, { passive: false });
    window.addEventListener('blur', () => {
      if (activeDrag) cleanupDrag();
      if (pendingDrag) { clearTimeout(pendingDrag.timer); pendingDrag = null; }
      if (editorDrag) { editorDrag = null; dom.editorCard.classList.remove('is-dragging'); }
      cleanupSheetDrag();
      resetSwipeState();
    });
    window.addEventListener('keydown', onGlobalKeyDown);
    window.addEventListener('click', onWindowClickCapture, true);
    window.addEventListener('pointerdown', onWindowPointerDownCapture, true);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('resize', onWindowResize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onVisualViewportChange);
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) tickClock();
    });
    dom.app.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.task-row, .qcard, .ed-quads, .editor-head')) e.preventDefault();
    });
  }

  function setupObservers() {
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(onBoardResizeObserver);
      ro.observe(dom.board);
    }
    window.setInterval(tickClock, 30000);
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register('./sw.js').catch(() => { /* 静默失败 */ });
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });
  }

  /* 清理可能由托管平台注入的徽标 */
  const PLATFORM_BADGE_SELECTOR = '#qoder-sites-watermark, qoder-sites-badge, [id^="qoder-sites"], [class*="qoder-sites"]';

  function removePlatformBadges(root) {
    if (!root) return;
    if (root.nodeType === 1) {
      try {
        if (root.matches && root.matches(PLATFORM_BADGE_SELECTOR)) {
          root.remove();
          return;
        }
      } catch (_) { /* ignore */ }
    }
    if (root.querySelectorAll) {
      root.querySelectorAll(PLATFORM_BADGE_SELECTOR).forEach((el) => el.remove());
    }
  }

  function watchPlatformBadges() {
    removePlatformBadges(document);
    if (typeof MutationObserver !== 'function') return;
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((m) => {
        m.addedNodes.forEach((node) => removePlatformBadges(node));
      });
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function init() {
    watchPlatformBadges();
    buildEdQuads();
    state.tasks = loadLocalTasks();
    lastRenderedDay = startOfDay(Date.now());
    lastViewportDesktop = isDesktop();
    syncAppHeight();
    dom.app.classList.toggle('sidebar-open', state.sidebarOpen);
    renderHeaderDate();
    updateBoardPresentation();
    updateArchiveA11y();
    renderBoard({ animate: false });
    renderArchive();
    persist();
    bindEvents();
    setupObservers();
    syncHistory();
    registerServiceWorker();
  }

  init();
})();
