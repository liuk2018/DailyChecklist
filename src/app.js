// app.js — 我的每日清单 Win 版界面与交互
// Tauri 环境：tauri-plugin-store 本地持久化 + tauri-plugin-http 走 Rust 发 WebDAV 请求
// 浏览器环境（调试）：localStorage + 普通 fetch 回退

import { mergeData, deriveDone, activeLeaves } from './merge.js';
import {
  newId, todayStr, emptyData, ensureDay, syncDayWithTemplate,
  refreshMirror, dayProgress, paletteFor,
} from './model.js';
import { createSyncEngine } from './sync.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- 存储层 ----------------
const inTauri = typeof window !== 'undefined' && !!window.__TAURI__;
let store = null;
let fetchFn = (...args) => window.fetch(...args);

async function initStorage() {
  if (inTauri) {
    const { load } = await import('./vendor/plugin-store.js');
    store = await load('dailylist.json', { autoSave: true });
    const http = await import('./vendor/plugin-http.js');
    fetchFn = http.fetch;
  }
}
async function kvGet(key) {
  if (store) return (await store.get(key)) ?? null;
  const raw = localStorage.getItem('dailylist:' + key);
  return raw ? JSON.parse(raw) : null;
}
async function kvSet(key, value) {
  if (store) { await store.set(key, value); await store.save(); }
  else localStorage.setItem('dailylist:' + key, JSON.stringify(value));
}

// ---------------- 家长 / 学生模式 ----------------
// 默认学生模式，每次启动都是学生模式（mode 不持久化）。
// PIN 只存 SHA-256 哈希（settings.pinHash，本地保存、不进同步数据）；
// 未改过 PIN 时用默认哈希校验。
const DEFAULT_PIN_HASH = '13cb9841bce05f1fffaff35bbdbfb16d8c16ab801e31572321e2365ba6ab473a';
let mode = 'student'; // 'student' | 'parent'
const isParent = () => mode === 'parent';
let idleTimer = null;
const PARENT_IDLE_MS = 10 * 60 * 1000;

async function sha256Hex(text) {
  if (!globalThis.crypto?.subtle) {
    throw new Error('当前环境不支持 PIN 校验（需要安全上下文，如应用内或 localhost 打开）');
  }
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function resetIdleTimer() {
  clearTimeout(idleTimer);
  if (!isParent()) return;
  idleTimer = setTimeout(() => exitParentMode(true), PARENT_IDLE_MS);
}

function enterParentMode() {
  mode = 'parent';
  editing = false; adding = null; renaming = null;
  resetIdleTimer();
  render();
  toast('已进入家长模式');
}

function exitParentMode(auto = false) {
  if (!isParent()) return;
  mode = 'student';
  editing = false; adding = null; renaming = null;
  clearTimeout(idleTimer);
  $('#settings-modal').classList.add('hidden');
  render();
  toast(auto ? '家长模式闲置超时，已回到学生模式' : '已回到学生模式');
}

// 顶栏 / 底部按模式显隐（学生模式看不到编辑、设置、家长已看按钮）
function renderMode() {
  const parent = isParent();
  $('#btn-edit').classList.toggle('hidden', !parent);
  $('#btn-settings').classList.toggle('hidden', !parent);
  $('#btn-mode').classList.toggle('hidden', parent);
  $('#mode-badge').classList.toggle('hidden', !parent);
  $('#btn-exit-parent').classList.toggle('hidden', !parent);
  $('#btn-parent').classList.toggle('hidden', !parent);
  $('#parent-status').classList.toggle('hidden', parent);
  if (!parent && editing) editing = false;
}

// ---------------- 状态 ----------------
let data = null;
let settings = { webdavUrl: '', username: '', password: '', remoteDir: 'dailylist', pinHash: null,
  weatherLat: '30.519', weatherLon: '114.347' }; // 默认武汉市洪山区虎泉街
let weatherText = '';
let collapsed = {}; // { [itemId|subId]: true }
let viewDate = todayStr();
let editing = false;
let calCursor = new Date(); calCursor.setDate(1);
let adding = null;   // { subId, type: 'entry'|'detail' }
let renaming = null; // { kind: 'entry'|'detail', id }
let lastAllDone = false;
let syncEngine = null;
let pushTimer = null;
let lastSync = null; // { ok, at, message }

const isToday = () => viewDate === todayStr();
const viewDay = () => data.days[viewDate] ?? null;

async function persist() {
  await kvSet('data', data);
  await kvSet('settings', settings);
  await kvSet('collapsed', collapsed);
}

function schedulePush() {
  if (!settings.webdavUrl) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { syncEngine?.push().catch(() => {}); }, 2000);
}

// 所有数据变更走这里：推导完成状态 → 镜像刷新 → 落盘 → 防抖上传 → 重渲染
async function mutate(fn, { rerender = true } = {}) {
  fn();
  const today = data.days[todayStr()];
  if (today) refreshMirror(today);
  deriveDone(data);
  await persist();
  schedulePush();
  if (rerender) render();
  checkCelebration();
}

function checkCelebration() {
  const day = data.days[todayStr()];
  const { done, total } = dayProgress(day);
  const all = total > 0 && done === total;
  if (all && !lastAllDone && isToday()) celebrate();
  lastAllDone = all;
}

function celebrate() {
  const box = $('#celebration');
  box.classList.remove('hidden');
  box.innerHTML = '';
  const glyphs = ['⭐', '🌟', '✨', '🎉', '★'];
  for (let i = 0; i < 42; i++) {
    const s = document.createElement('span');
    s.className = 'fall-star';
    s.textContent = glyphs[i % glyphs.length];
    s.style.left = Math.random() * 100 + 'vw';
    s.style.animationDuration = 1.8 + Math.random() * 1.6 + 's';
    s.style.animationDelay = Math.random() * 0.7 + 's';
    box.appendChild(s);
  }
  setTimeout(() => { box.classList.add('hidden'); box.innerHTML = ''; }, 4200);
}

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

// ---------------- 彩虹圆盘 ----------------
function disc(pct, size, centerText) {
  const p = Math.max(0, Math.min(100, pct));
  const stops = [
    ['#EF5350', 0], ['#FFA726', 0.2], ['#FFEE58', 0.4], ['#66BB6A', 0.6], ['#42A5F5', 0.8],
  ].map(([c, f]) => `${c} ${(p * f).toFixed(1)}%`).join(', ');
  const bg = p > 0
    ? `conic-gradient(from -90deg, ${stops}, #42A5F5 ${p}%, #EFEBE9 ${p}%)`
    : '#EFEBE9';
  const inner = Math.round(size * 0.68);
  return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${bg};
    display:flex;align-items:center;justify-content:center;margin:0 auto">
    <div style="width:${inner}px;height:${inner}px;border-radius:50%;background:#fff;
    display:flex;align-items:center;justify-content:center;font-size:${Math.round(size * 0.24)}px;
    font-weight:bold;color:#6D4C41">${esc(centerText)}</div></div>`;
}

function starsFor(pct) {
  if (pct >= 100) return 5;
  if (pct >= 80) return 4;
  if (pct >= 60) return 3;
  if (pct >= 40) return 2;
  if (pct >= 20) return 1;
  return 0;
}

// ---------------- 渲染 ----------------
const WEEK_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
function mondayOf(d) {
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  const offset = (x.getDay() + 6) % 7;
  x.setDate(x.getDate() - offset);
  return x;
}

function renderHeader() {
  const d = new Date(viewDate + 'T00:00:00');
  const week = WEEK_NAMES[(d.getDay() + 6) % 7];
  $('#date-line').textContent =
    `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${week}` +
    (isToday() ? ' · 今天' : '');
  const wl = $('#weather-line');
  wl.innerHTML = weatherText.split('\n').map(esc).join('<br>');
  wl.classList.toggle('hidden', !weatherText || !isToday());
  $('#readonly-banner').classList.toggle('hidden', isToday());
  if (!isToday()) $('#readonly-text').textContent = `正在查看 ${viewDate} 的记录（只读）`;
  renderSyncStatus();
}

function renderSyncStatus() {
  const el = $('#sync-status');
  if (!settings.webdavUrl) {
    el.textContent = '未配置同步（设置里填写 WebDAV）';
    el.className = '';
    return;
  }
  if (!lastSync) { el.textContent = ''; return; }
  const time = new Date(lastSync.at).toLocaleTimeString('zh-CN', { hour12: false });
  el.textContent = lastSync.ok
    ? `上次同步 ${time} ✓`
    : `同步失败 ${time}：${lastSync.message}（本地数据已保留）`;
  el.className = lastSync.ok ? '' : 'error';
  const ss = $('#settings-status');
  if (ss) {
    ss.textContent = el.textContent;
    ss.className = lastSync.ok ? '' : 'error';
  }
}

function renderProgress() {
  const day = viewDay();
  const { done, total } = dayProgress(day);
  const pct = total ? Math.round((done / total) * 100) : 0;

  // 本周（周一到周日），分母只算到今天
  const mon = mondayOf(new Date());
  let wDone = 0, wTotal = 0;
  const dayCells = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(mon); d.setDate(mon.getDate() + i);
    const ds = todayStr(d);
    const p = dayProgress(data.days[ds]);
    const isFuture = ds > todayStr();
    if (!isFuture) { wDone += p.done; wTotal += p.total; }
    const dpct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    dayCells.push(`<div class="week-day ${ds === todayStr() ? 'today' : ''}">
      <span class="ring">${disc(isFuture ? 0 : dpct, 46, isFuture ? '·' : `${p.done}/${p.total}`)}</span>
      <div>${WEEK_NAMES[i]}</div></div>`);
  }
  const wPct = wTotal ? Math.round((wDone / wTotal) * 100) : 0;

  $('#progress-card').innerHTML = `
    <div class="disc-wrap">${disc(pct, 96, pct + '%')}
      <div class="disc-label">${isToday() ? '今日' : '当日'} ${done}/${total} 项</div></div>
    <div class="disc-wrap">${disc(wPct, 96, wPct + '%')}
      <div class="disc-label">本周 ${wDone}/${wTotal} 项</div></div>
    <div class="week-discs">${dayCells.join('')}</div>`;

  const stars = starsFor(pct);
  $('#stars-line').innerHTML =
    '⭐'.repeat(stars) + '☆'.repeat(5 - stars) +
    `<span class="score">今日得分 ${done}/${total} 项</span>`;
}

// 完成状态标签：已完成绿色 / 未完成橙色
const statusTag = (done) =>
  `<span class="status-tag ${done ? 'done' : 'todo'}">${done ? '已完成' : '未完成'}</span>`;

function leafRow(leaf, kind, subId, readonly) {
  const isRenaming = renaming?.kind === kind && renaming?.id === leaf.id;
  const textHtml = isRenaming
    ? `<input class="rename-input" data-rename-input value="${esc(leaf.text)}" />`
    : `<span class="leaf-text">${esc(leaf.text)}</span>`;
  return `<div class="leaf-row ${leaf.done ? 'done' : ''}">
    <button class="small-check" data-action="toggle-leaf" data-kind="${kind}"
      data-sub="${subId}" data-id="${leaf.id}" ${readonly ? 'disabled' : ''}>${leaf.done ? '✓' : ''}</button>
    ${textHtml}
    ${leaf.source === 'today' ? '<span class="today-tag">今天</span>' : ''}
    ${statusTag(leaf.done)}
    ${readonly || !isParent() || leaf.source === 'mirror' ? '' : `
      <button class="icon-btn" data-action="rename-leaf" data-kind="${kind}" data-id="${leaf.id}" title="改名">✏️</button>
      <button class="icon-btn danger" data-action="delete-leaf" data-kind="${kind}"
        data-sub="${subId}" data-id="${leaf.id}" title="删除">✕</button>`}
  </div>`;
}

function addRow(subId, type, placeholder) {
  if (!adding || adding.subId !== subId || adding.type !== type) return '';
  return `<div class="add-row">
    <input data-add-input placeholder="${placeholder}" />
    <button class="tool-btn primary" data-action="confirm-add">添加</button>
    <button class="tool-btn" data-action="cancel-add">取消</button>
  </div>`;
}

function subBlock(item, sub, readonly) {
  const entries = activeLeaves(sub.entries);
  const details = activeLeaves(sub.details);
  const isSubject = sub.kind === 'subject';
  const leaves = isSubject ? entries : details;
  const hasLeaves = leaves.length > 0;
  const doneCount = leaves.filter((l) => l.done).length;
  const foldable = sub.hasDetails || isSubject;
  const isCollapsed = !!collapsed[sub.id];
  const manualToggle = !hasLeaves && !readonly;

  let hint = '';
  if (isSubject && !hasLeaves) hint = '<span class="sub-hint">没作业点一下完成</span>';
  if (!isSubject && sub.mirrorHomework && !hasLeaves)
    hint = '<span class="sub-hint">第 8 项还没填今天的作业，可手动添加或点一下完成</span>';

  let leavesHtml = '';
  if (foldable && !isCollapsed) {
    if (hasLeaves) {
      leavesHtml = `<div class="leaves">${leaves.map((l) =>
        leafRow(l, isSubject ? 'entry' : 'detail', sub.id, readonly)).join('')}</div>`;
    } else if (isSubject) {
      leavesHtml = '';
    } else if (sub.mirrorHomework) {
      leavesHtml = '<div class="empty-hint">还没有作业条目</div>';
    }
    if (!readonly && isParent()) {
      leavesHtml += isSubject
        ? addRow(sub.id, 'entry', '输入作业名字，留空自动编号，回车连续添加')
        : addRow(sub.id, 'detail', '输入名称，回车连续添加');
    }
  }

  const addBtn = readonly || !isParent() ? '' : isSubject
    ? `<button class="add-btn" style="background:${item.color}" data-action="start-add"
         data-sub="${sub.id}" data-type="entry">＋作业</button>`
    : sub.hasDetails
      ? `<button class="add-btn" style="background:${item.color}" data-action="start-add"
           data-sub="${sub.id}" data-type="detail">＋添加</button>`
      : '';

  return `<div class="sub-block">
    <div class="sub-row ${sub.done ? 'done' : ''} ${manualToggle || foldable ? 'clickable' : ''}"
      data-action="sub-row" data-item="${item.id}" data-sub="${sub.id}">
      <button class="small-check" data-action="sub-check" data-item="${item.id}"
        data-sub="${sub.id}" ${readonly ? 'disabled' : ''}>${sub.done ? '✓' : ''}</button>
      <span class="sub-text">${esc(sub.text)}${hint}</span>
      ${hasLeaves ? `<span class="mini-progress">${doneCount}/${leaves.length}${isSubject ? ' 条' : ''}</span>` : ''}
      ${foldable ? `<span class="fold-arrow ${isCollapsed ? 'collapsed' : ''}">▾</span>` : ''}
      ${statusTag(sub.done)}
      ${addBtn}
    </div>
    ${leavesHtml}
  </div>`;
}

function itemBlock(item, index, readonly) {
  const subs = item.subs.filter((s) => !s.deleted);
  const hasSubs = subs.length > 0;
  const doneSubs = subs.filter((s) => s.done).length;
  const isCollapsed = !!collapsed[item.id];
  const subsHtml = hasSubs && !isCollapsed
    ? `<div class="subs">${subs.map((s) => subBlock(item, s, readonly)).join('')}</div>`
    : '';
  return `<div class="item-block">
    <div class="item-row ${item.done ? 'done' : ''} clickable" style="background:${item.bg}"
      data-action="item-row" data-item="${item.id}">
      <span class="num-circle" style="background:${item.accent}">${index + 1}</span>
      <span class="icon-circle" style="color:${item.color}">${esc(item.icon)}</span>
      <span class="item-text" style="color:${item.color}">${esc(item.text)}</span>
      ${item.done ? '<span class="done-mark">✅</span>' : ''}
      ${hasSubs ? `<span class="mini-progress">${doneSubs}/${subs.length}</span>
        <span class="fold-arrow ${isCollapsed ? 'collapsed' : ''}">▾</span>` : ''}
      ${statusTag(item.done)}
      <span class="big-check">${item.done ? '✓' : ''}</span>
    </div>
    ${subsHtml}
  </div>`;
}

function renderLists() {
  const day = viewDay();
  const readonly = !isToday();
  if (!day) {
    $('#pending-list').innerHTML = '<div class="empty-hint">这一天没有记录</div>';
    $('#done-list').innerHTML = '';
    $('#done-section').classList.add('hidden');
    return;
  }
  const indexed = day.items.map((item, i) => ({ item, i }));
  const pending = indexed.filter(({ item }) => !item.done);
  const done = indexed.filter(({ item }) => item.done);
  $('#pending-list').innerHTML = pending.length
    ? pending.map(({ item, i }) => itemBlock(item, i, readonly)).join('')
    : '<div class="empty-hint">全部做完啦 🎉</div>';
  $('#done-section').classList.toggle('hidden', done.length === 0);
  $('#done-list').innerHTML = done.map(({ item, i }) => itemBlock(item, i, readonly)).join('');

  // 评语：非聚焦时才回填，避免打断拼音组字
  const reviewEl = $('#review-input');
  if (document.activeElement !== reviewEl) reviewEl.value = day.review ?? '';
  reviewEl.disabled = readonly;
  // 自我评语只有学生能写，家长模式只读
  reviewEl.readOnly = isParent() && !readonly;
  reviewEl.placeholder = isParent() ? '自我评语（学生填写，家长只读）' : '今天表现怎么样？写一句吧';

  const parentBtn = $('#btn-parent');
  if (day.parentAt) {
    const t = new Date(day.parentAt);
    parentBtn.textContent = `家长已看 ✓ ${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`;
    parentBtn.classList.add('confirmed');
  } else {
    parentBtn.textContent = '家长已看';
    parentBtn.classList.remove('confirmed');
  }
  parentBtn.disabled = readonly;
  // 学生模式只读显示家长确认状态
  const parentStatus = $('#parent-status');
  if (day.parentAt) {
    const t = new Date(day.parentAt);
    parentStatus.textContent = `家长已看 ✓ ${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`;
    parentStatus.classList.add('confirmed');
  } else {
    parentStatus.textContent = '家长还没看';
    parentStatus.classList.remove('confirmed');
  }

  // 添加/改名输入框自动聚焦
  const addInput = document.querySelector('[data-add-input]');
  if (addInput) addInput.focus();
  const renameInput = document.querySelector('[data-rename-input]');
  if (renameInput) { renameInput.focus(); renameInput.select(); }
}

function render() {
  renderMode();
  renderHeader();
  $('#main-view').classList.toggle('hidden', editing);
  $('#edit-view').classList.toggle('hidden', !editing);
  if (editing) renderEdit();
  else { renderProgress(); renderLists(); renderLongTerm(); renderExtras(); renderInterest(); }
}

// ---------------- 编辑模式 ----------------
function renderEdit() {
  const t = data.template;
  const itemsHtml = t.items.map((item, ii) => `
    <div class="edit-item">
      <div class="edit-row">
        <span class="num-circle" style="background:${item.accent}">${ii + 1}</span>
        <input type="text" class="grow" value="${esc(item.text)}"
          data-edit="item-text" data-item="${item.id}" />
        <button class="tool-btn" data-action="add-sub" data-item="${item.id}">＋子项</button>
        <button class="icon-btn danger" data-action="delete-item" data-item="${item.id}">🗑 删除大项</button>
      </div>
      ${item.subs.map((sub) => `
      <div class="edit-sub">
        <div class="edit-row">
          <input type="text" class="grow" value="${esc(sub.text)}"
            data-edit="sub-text" data-item="${item.id}" data-sub="${sub.id}" />
          <button class="icon-btn danger" data-action="delete-sub"
            data-item="${item.id}" data-sub="${sub.id}">🗑</button>
        </div>
        <div class="edit-row switches">
          <label><input type="checkbox" data-edit="sub-kind" data-item="${item.id}"
            data-sub="${sub.id}" ${sub.kind === 'subject' ? 'checked' : ''} /> 科目·可加作业</label>
          <label><input type="checkbox" data-edit="sub-details" data-item="${item.id}"
            data-sub="${sub.id}" ${sub.hasDetails ? 'checked' : ''} /> 可加细节条目</label>
          <label><input type="checkbox" data-edit="sub-mirror" data-item="${item.id}"
            data-sub="${sub.id}" ${sub.mirrorHomework ? 'checked' : ''} /> 自动显示作业</label>
        </div>
        ${sub.hasDetails ? `
        <div class="edit-details">
          <div class="edit-label">固定细节（每天出现）</div>
          <div>${sub.details.map((d) => `<span class="chip">${esc(d.text)}
            <button data-action="delete-fixed" data-item="${item.id}" data-sub="${sub.id}"
              data-id="${d.id}">✕</button></span>`).join('')}</div>
          <div class="edit-row">
            <input type="text" placeholder="新增固定细节，回车添加"
              data-fixed-input data-item="${item.id}" data-sub="${sub.id}" />
          </div>
        </div>` : ''}
      </div>`).join('')}
    </div>`).join('');

  $('#edit-view').innerHTML = `
    <div class="edit-head">
      <h2>编辑清单</h2>
      <button class="tool-btn primary" data-action="exit-edit">完成</button>
    </div>
    <p class="hint">改动只影响今天和以后，历史记录不变。</p>
    ${itemsHtml}
    <button class="tool-btn" data-action="add-item">＋ 新增大项</button>`;
}

function templateChanged() {
  data.template.updatedAt = Date.now();
  const today = ensureDay(data, todayStr());
  syncDayWithTemplate(today, data.template, todayStr());
  refreshMirror(today);
}

const findTemplateItem = (id) => data.template.items.find((i) => i.id === id);
const findTemplateSub = (itemId, subId) =>
  findTemplateItem(itemId)?.subs.find((s) => s.id === subId);
const findDayItem = (id) => viewDay()?.items.find((i) => i.id === id);
const findDaySub = (itemId, subId) =>
  findDayItem(itemId)?.subs.find((s) => s.id === subId);

// ---------------- 交互 ----------------
async function toggleItem(itemId) {
  if (!isToday()) return;
  const item = findDayItem(itemId);
  if (!item) return;
  if (item.subs.length > 0) {
    // 有子项：点行折叠/展开
    collapsed[itemId] = !collapsed[itemId];
    await kvSet('collapsed', collapsed);
    render();
    return;
  }
  await mutate(() => {
    item.done = !item.done;
    item.updatedAt = Date.now();
    viewDay().updatedAt = Date.now();
  });
}


// Tauri WebView 里原生 confirm/prompt 不可用（静默返回 false/null），用自绘弹窗替代
function askConfirm(msg) {
  return new Promise((resolve) => {
    $('#confirm-title').textContent = '确认';
    $('#confirm-msg').textContent = msg;
    $('#confirm-input-wrap').classList.add('hidden');
    $('#confirm-modal').classList.remove('hidden');
    const done = (v) => { $('#confirm-modal').classList.add('hidden'); resolve(v); };
    $('#confirm-ok').onclick = () => done(true);
    $('#confirm-cancel').onclick = () => done(false);
  });
}
function askPrompt(title, initial) {
  return new Promise((resolve) => {
    $('#confirm-title').textContent = title;
    $('#confirm-msg').textContent = '';
    $('#confirm-input-wrap').classList.remove('hidden');
    const input = $('#confirm-input');
    input.value = initial ?? '';
    $('#confirm-modal').classList.remove('hidden');
    input.focus(); input.select();
    const done = (v) => { $('#confirm-modal').classList.add('hidden'); resolve(v); };
    $('#confirm-ok').onclick = () => done(input.value);
    $('#confirm-cancel').onclick = () => done(null);
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) done(input.value); };
  });
}

const PARENT_ACTIONS = new Set([
  'start-add', 'confirm-add', 'rename-leaf', 'delete-leaf',
  'add-item', 'delete-item', 'add-sub', 'delete-sub', 'delete-fixed',
  'add-longterm', 'delete-longterm', 'add-extra', 'delete-extra',
]);

async function handleAction(action, el) {
  if (!isParent() && PARENT_ACTIONS.has(action)) return;
  const { item: itemId, sub: subId, id, kind, type } = el.dataset;
  switch (action) {
    case 'item-row':
      await toggleItem(itemId);
      break;
    case 'sub-row': {
      // 点子项行：可折叠的折叠/展开（勾选走 sub-check 按钮）
      const sub = findDaySub(itemId, subId);
      if (sub && (sub.hasDetails || sub.kind === 'subject')) {
        collapsed[subId] = !collapsed[subId];
        await kvSet('collapsed', collapsed);
        render();
      }
      break;
    }
    case 'sub-check': {
      if (!isToday()) return;
      const sub = findDaySub(itemId, subId);
      if (!sub) return;
      const leaves = sub.kind === 'subject'
        ? activeLeaves(sub.entries) : activeLeaves(sub.details);
      if (leaves.length > 0) {
        toast(sub.kind === 'subject' ? '把作业条目勾完，科目自动完成' : '把细节条目勾完，子项自动完成');
        return;
      }
      await mutate(() => {
        sub.done = !sub.done;
        sub.updatedAt = Date.now();
        viewDay().updatedAt = Date.now();
      });
      break;
    }
    case 'toggle-leaf': {
      if (!isToday()) return;
      const sub = [...viewDay().items.flatMap((i) => i.subs)].find((s) => s.id === subId);
      const leaf = (kind === 'entry' ? sub?.entries : sub?.details)?.find((l) => l.id === id);
      if (!leaf) return;
      await mutate(() => {
        leaf.done = !leaf.done;
        leaf.updatedAt = Date.now();
        viewDay().updatedAt = Date.now();
      });
      break;
    }
    case 'start-add':
      adding = { subId, type };
      collapsed[subId] = false;
      render();
      break;
    case 'cancel-add':
      adding = null;
      render();
      break;
    case 'confirm-add':
      await confirmAdd();
      break;
    case 'rename-leaf':
      renaming = { kind, id };
      render();
      break;
    case 'toggle-longterm': {
      if (!isToday()) return;
      const e = (data.longTerm ?? []).find((x) => x.id === id);
      if (!e) return;
      await mutate(() => { e.done = !e.done; e.updatedAt = Date.now(); });
      break;
    }
    case 'delete-longterm': {
      if (!(await askConfirm('删除这条长期作业？'))) return;
      const e = (data.longTerm ?? []).find((x) => x.id === id);
      if (!e) return;
      await mutate(() => { e.deleted = true; e.updatedAt = Date.now(); });
      break;
    }
    case 'add-longterm': {
      const text = $('#lt-text').value.trim();
      const due = $('#lt-due').value;
      if (!text) { toast('先填写长期作业内容'); return; }
      if (!due) { toast('请选择截止日期'); return; }
      await mutate(() => {
        data.longTerm = data.longTerm ?? [];
        data.longTerm.push({ id: newId('lt'), subject: $('#lt-subject').value, text,
          assignedDate: todayStr(), dueDate: due, done: false,
          updatedAt: Date.now(), deleted: false });
      });
      break;
    }
    case 'toggle-interest': {
      if (!isToday() || !isParent()) return;
      await mutate(() => {
        const day = viewDay();
        day.interestClass = day.interestClass ??
          { present: false, name: '写字班', done: false, updatedAt: 0 };
        day.interestClass.present = !day.interestClass.present;
        if (day.interestClass.present) day.interestClass.done = false;
        day.interestClass.updatedAt = Date.now();
        if (!day.interestClass.present) {
          // 留墓碑子项，防止同步合并时旧数据把写字班复活
          const item1 = day.items?.find((i) => i.id === 'item-1');
          if (item1 && !item1.subs.some((x) => x.id === 'sub-interest')) {
            item1.subs.push({ id: 'sub-interest', text: '兴趣班', kind: 'check',
              hasDetails: false, mirrorHomework: false, sort: 99, details: [],
              entries: [], done: false, deleted: true, updatedAt: Date.now() });
          }
        }
        day.updatedAt = Date.now();
      });
      break;
    }
    case 'toggle-interest-done': {
      if (!isToday()) return;
      await mutate(() => {
        const ic = viewDay().interestClass;
        ic.done = !ic.done; ic.updatedAt = Date.now();
        viewDay().updatedAt = Date.now();
      });
      break;
    }
    case 'rename-interest': {
      if (!isToday() || !isParent()) return;
      const name = await askPrompt('写字班名称', viewDay().interestClass.name);
      if (!name?.trim()) return;
      await mutate(() => {
        viewDay().interestClass.name = name.trim();
        viewDay().interestClass.updatedAt = Date.now();
        viewDay().updatedAt = Date.now();
      });
      break;
    }
    case 'toggle-extra': {
      if (!isToday()) return;
      const e = (viewDay().extras ?? []).find((x) => x.id === id);
      if (!e) return;
      await mutate(() => { e.done = !e.done; e.updatedAt = Date.now(); viewDay().updatedAt = Date.now(); });
      break;
    }
    case 'delete-extra': {
      if (!(await askConfirm('删除这一条？'))) return;
      const e = (viewDay().extras ?? []).find((x) => x.id === id);
      if (!e) return;
      await mutate(() => { e.deleted = true; e.updatedAt = Date.now(); viewDay().updatedAt = Date.now(); });
      break;
    }
    case 'add-extra': {
      const text = $('#extra-text').value.trim();
      if (!text) { toast('先填写额外项内容'); return; }
      await mutate(() => {
        const day = viewDay();
        day.extras = day.extras ?? [];
        day.extras.push({ id: newId('extra'), text, done: false,
          updatedAt: Date.now(), deleted: false });
        day.updatedAt = Date.now();
      });
      break;
    }
    case 'delete-leaf': {
      if (!(await askConfirm('删除这一条？'))) return;
      const sub = [...viewDay().items.flatMap((i) => i.subs)].find((s) => s.id === subId);
      const leaf = (kind === 'entry' ? sub?.entries : sub?.details)?.find((l) => l.id === id);
      if (!leaf) return;
      await mutate(() => {
        leaf.deleted = true;
        leaf.updatedAt = Date.now();
        viewDay().updatedAt = Date.now();
      });
      break;
    }
    // ---- 编辑模式 ----
    case 'exit-edit':
      editing = false;
      render();
      break;
    case 'add-item': {
      const n = data.template.items.length;
      await mutate(() => {
        data.template.items.push({
          id: newId('item'), text: '新的一项', icon: '新',
          ...paletteFor(n), sort: n, subs: [],
        });
        templateChanged();
      });
      break;
    }
    case 'delete-item': {
      const item = findTemplateItem(itemId);
      if (!(await askConfirm(`删除大项「${item?.text}」？今天起不再出现，历史记录保留。`))) return;
      await mutate(() => {
        data.template.items = data.template.items.filter((i) => i.id !== itemId);
        data.template.items.forEach((i, idx) => { i.sort = idx; });
        templateChanged();
      });
      break;
    }
    case 'add-sub': {
      const item = findTemplateItem(itemId);
      await mutate(() => {
        item.subs.push({
          id: newId('sub'), text: '新子项', kind: 'check',
          hasDetails: false, mirrorHomework: false,
          sort: item.subs.length, details: [],
        });
        templateChanged();
      });
      break;
    }
    case 'delete-sub': {
      const sub = findTemplateSub(itemId, subId);
      if (!(await askConfirm(`删除子项「${sub?.text}」？`))) return;
      await mutate(() => {
        const item = findTemplateItem(itemId);
        item.subs = item.subs.filter((s) => s.id !== subId);
        item.subs.forEach((s, idx) => { s.sort = idx; });
        templateChanged();
      });
      break;
    }
    case 'delete-fixed': {
      await mutate(() => {
        const sub = findTemplateSub(itemId, subId);
        sub.details = sub.details.filter((d) => d.id !== id);
        templateChanged();
      });
      break;
    }
  }
}

async function confirmAdd() {
  if (!isParent()) return;
  const input = document.querySelector('[data-add-input]');
  if (!input || !adding) return;
  const text = input.value.trim();
  const { subId, type } = adding;
  const sub = [...viewDay().items.flatMap((i) => i.subs)].find((s) => s.id === subId);
  if (!sub) { adding = null; render(); return; }
  await mutate(() => {
    const now = Date.now();
    if (type === 'entry') {
      const count = activeLeaves(sub.entries).length;
      sub.entries.push({
        id: newId('entry'), text: text || `作业 ${count + 1}`,
        done: false, updatedAt: now, deleted: false,
      });
    } else {
      if (!text) return;
      sub.details.push({
        id: newId('det'), text, done: false, source: 'today',
        updatedAt: now, deleted: false,
        sort: 1000 + activeLeaves(sub.details).length,
      });
    }
    viewDay().updatedAt = now;
  }, { rerender: false });
  // 回车连续添加：保持输入行打开并清空（mutate 已落盘，这里只重渲染）
  render();
}

async function confirmRename() {
  if (!isParent()) return;
  const input = document.querySelector('[data-rename-input]');
  if (!input || !renaming) return;
  const text = input.value.trim();
  const { kind, id } = renaming;
  renaming = null;
  if (!text) { render(); return; }
  await mutate(() => {
    for (const item of viewDay().items) {
      for (const sub of item.subs) {
        const leaf = (kind === 'entry' ? sub.entries : sub.details).find((l) => l.id === id);
        if (leaf) { leaf.text = text; leaf.updatedAt = Date.now(); }
      }
    }
    viewDay().updatedAt = Date.now();
  });
}

// ---------------- 长期作业 ----------------
// 本周布置、过几天/下周交：单独分区，每天显示到截止日（逾期未完成继续显示并标红）
function activeLongTerm() {
  const today = todayStr();
  return (data.longTerm ?? []).filter((e) => !e.deleted && e.assignedDate <= today &&
    (!e.done || e.dueDate >= today));
}
function renderLongTerm() {
  const list = activeLongTerm();
  const section = $('#longterm-section');
  const showAdd = isParent() && isToday();
  section.classList.toggle('hidden', list.length === 0 && !showAdd);
  if (section.classList.contains('hidden')) return;
  const today = todayStr();
  const rows = list.map((e) => {
    const overdue = !e.done && e.dueDate < today;
    const dueLabel = e.dueDate === today ? '今天交' : `${e.dueDate.slice(5)} 交`;
    return `<div class="leaf-row ${e.done ? 'done' : ''}">
      <button class="small-check" data-action="toggle-longterm" data-id="${e.id}"
        ${isToday() ? '' : 'disabled'}>${e.done ? '✓' : ''}</button>
      <span class="leaf-text">${esc(e.subject)}·${esc(e.text)}</span>
      <span class="due-tag ${overdue ? 'overdue' : ''}">${overdue ? '已逾期 · ' : ''}${dueLabel}</span>
      ${statusTag(e.done)}
      ${isParent() && isToday() ? `<button class="icon-btn danger" data-action="delete-longterm"
        data-id="${e.id}" title="删除">✕</button>` : ''}
    </div>`;
  }).join('');
  const addForm = showAdd ? `<div class="add-row longterm-add">
      <select id="lt-subject"><option>语文</option><option>数学</option><option>英语</option><option>其他</option></select>
      <input id="lt-text" placeholder="长期作业内容" />
      <input id="lt-due" type="date" />
      <button class="tool-btn primary" data-action="add-longterm">＋长期作业</button>
    </div>` : '';
  $('#longterm-list').innerHTML = (rows || '<div class="empty-hint">暂无长期作业</div>') + addForm;
}

// ---------------- 写字班 ----------------
// 与今日额外并列的独立项：周一/周六默认有，家长可增删、改名，学生勾选
function renderInterest() {
  const day = viewDay();
  const ic = day?.interestClass;
  const section = $('#interest-section');
  const showAdd = isParent() && isToday() && !ic?.present;
  section.classList.toggle('hidden', !ic?.present && !showAdd);
  if (section.classList.contains('hidden')) return;
  if (!ic?.present) {
    $('#interest-list').innerHTML = `<div class="add-row">
      <button class="tool-btn" data-action="toggle-interest">＋今日有写字班</button></div>`;
    return;
  }
  section.querySelector('.section-title').textContent = `${ic.name} ✍️`;
  $('#interest-list').innerHTML = `<div class="leaf-row">
      <span class="extra-mark">✍️</span>
      <span class="leaf-text">${esc(ic.name)}</span>
      ${isParent() && isToday() ? `
        <button class="icon-btn" data-action="rename-interest" title="改名">✏️</button>
        <button class="icon-btn danger" data-action="toggle-interest" title="移除">✕</button>` : ''}
    </div>`;
}

// ---------------- 今日额外项 ----------------
// 默认空白不显示；家长添加后才出现，学生勾选，次日不带 over
function renderExtras() {
  const day = viewDay();
  const extras = (day?.extras ?? []).filter((e) => !e.deleted);
  const section = $('#extras-section');
  const showAdd = isParent() && isToday();
  section.classList.toggle('hidden', extras.length === 0 && !showAdd);
  if (section.classList.contains('hidden')) return;
  const rows = extras.map((e) => `<div class="leaf-row">
      <span class="extra-mark">✨</span>
      <span class="leaf-text">${esc(e.text)}</span>
      ${isParent() && isToday() ? `<button class="icon-btn danger" data-action="delete-extra"
        data-id="${e.id}" title="删除">✕</button>` : ''}
    </div>`).join('');
  const addForm = showAdd ? `<div class="add-row">
      <input id="extra-text" placeholder="今日额外项，如：玩会多邻国、看会电视" />
      <button class="tool-btn primary" data-action="add-extra">＋添加</button>
    </div>` : '';
  $('#extras-list').innerHTML = rows + addForm;
}

// ---------------- 天气（Open-Meteo，免费无密钥） ----------------
const WEATHER_CODES = { 0:'晴',1:'晴间多云',2:'多云',3:'阴',45:'雾',48:'雾',51:'毛毛雨',53:'毛毛雨',
  55:'毛毛雨',56:'冻雨',57:'冻雨',61:'小雨',63:'中雨',65:'大雨',66:'冻雨',67:'冻雨',71:'小雪',
  73:'中雪',75:'大雪',77:'雪',80:'阵雨',81:'阵雨',82:'暴雨',85:'阵雪',86:'阵雪',95:'雷阵雨',96:'雷阵雨',99:'雷阵雨' };
async function loadWeather() {
  const lat = parseFloat(settings.weatherLat), lon = parseFloat(settings.weatherLon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=Asia%2FShanghai&forecast_days=2';
    const res = await fetch(url);
    if (!res.ok) return;
    const j = await res.json();
    const fmt = (i) => `${WEATHER_CODES[j.daily.weather_code[i]] ?? ''} ` +
      `${Math.round(j.daily.temperature_2m_min[i])}~${Math.round(j.daily.temperature_2m_max[i])}°C`;
    const tip = (i) => {
      const code = j.daily.weather_code[i];
      const tmin = j.daily.temperature_2m_min[i], tmax = j.daily.temperature_2m_max[i];
      if ([51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99].includes(code)) return '，记得带雨伞或雨衣 ☔';
      if ([71,73,75,77,85,86].includes(code)) return '，下雪路滑注意安全 ❄️';
      if (tmin <= 0) return '，注意保暖 🧣';
      if (tmax >= 32) return '，注意防暑多喝水 💧';
      if (code === 0 || code === 1) return '，适合户外活动 ☀️';
      return '';
    };
    weatherText = `🌤️ 今天 ${fmt(0)}${tip(0)}\n🌤️ 明天 ${fmt(1)}${tip(1)}`;
    renderHeader();
  } catch { /* 离线或接口失败：不显示，不打扰 */ }
}

// ---------------- 日历 ----------------
function renderCalendar() {
  const y = calCursor.getFullYear(), m = calCursor.getMonth();
  $('#cal-title').textContent = `${y}年${m + 1}月`;
  const first = new Date(y, m, 1);
  const lead = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  let html = WEEK_NAMES.map((w) => `<div class="cal-weekday">${w}</div>`).join('');
  for (let i = 0; i < lead; i++) html += '<div class="cal-day empty"></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const ds = todayStr(new Date(y, m, d));
    const p = dayProgress(data.days[ds]);
    const full = p.total > 0 && p.done === p.total;
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    const ringColor = !p.total ? '#E0E0E0' : full ? '#43A047' : pct > 0 ? '#FB8C00' : '#BDBDBD';
    html += `<button class="cal-day ${ds === todayStr() ? 'today' : ''} ${full ? 'full' : ''}"
      data-cal-day="${ds}">
      <span class="cal-ring" style="background:conic-gradient(from -90deg, ${ringColor} ${pct}%, #EFEBE9 ${pct}%)">
        <span class="cal-ring-inner">${d}</span></span>
      <span class="cal-prog">${p.total ? `${p.done}/${p.total}` : '·'}</span></button>`;
  }
  $('#cal-grid').innerHTML = html;
}

// 迁移：旧版兴趣班子项 → 独立写字班项（启动与每次同步合并后都执行，防远程旧数据带回）
function migrateData() {
  data.longTerm = data.longTerm ?? [];
  for (const day of Object.values(data.days ?? {})) {
    const item1 = day.items?.find((i) => i.id === 'item-1');
    const old = item1?.subs?.find((s) => s.id === 'sub-interest');
    if (old && !old.deleted) {
      item1.subs = item1.subs.filter((s) => s.id !== 'sub-interest');
      // 家长已移除（interestClass 更新时间晚于旧子项）时不复活
      if (!day.interestClass?.present &&
          (day.interestClass?.updatedAt ?? 0) <= (old.updatedAt ?? 0)) {
        day.interestClass = { present: true, name: '写字班', done: !!old.done, updatedAt: Date.now() };
      }
    }
    if (!day.interestClass) {
      day.interestClass = { present: false, name: '写字班', done: false, updatedAt: 0 };
    }
  }
}

// ---------------- 同步装配 ----------------
function setupSync() {
  syncEngine = createSyncEngine({
    fetchFn: (...args) => fetchFn(...args),
    getLocal: () => data,
    setLocal: async (merged) => {
      // 与当前本地再合并，避免同步期间的删除/修改被旧快照覆盖复活
      data = mergeData(data, merged);
      migrateData();
      ensureDay(data, todayStr());
      refreshMirror(data.days[todayStr()]);
      deriveDone(data);
      await persist();
      render();
    },
    getSettings: () => settings,
    onStatus: (s) => {
      if (s.state === 'ok') lastSync = { ok: true, at: s.at };
      if (s.state === 'error') lastSync = { ok: false, at: s.at, message: s.message };
      renderSyncStatus();
    },
  });
}

// ---------------- 初始化 ----------------
async function init() {
  await initStorage();
  const savedData = await kvGet('data');
  const initialized = await kvGet('initialized');
  if (savedData?.version === 1) {
    data = savedData;
  } else if (initialized) {
    // 已初始化过但数据为空：保持空模板，不复活默认 8 项
    data = { version: 1, template: { updatedAt: Date.now(), items: [] }, days: {} };
  } else {
    data = emptyData();
    await kvSet('initialized', true);
  }
  settings = { ...settings, ...(await kvGet('settings') ?? {}) };
  migrateData();
  collapsed = (await kvGet('collapsed')) ?? {};
  ensureDay(data, todayStr());
  refreshMirror(data.days[todayStr()]);
  deriveDone(data);
  const { done, total } = dayProgress(data.days[todayStr()]);
  lastAllDone = total > 0 && done === total;
  await persist();
  setupSync();
  render();
  loadWeather();
  if (settings.webdavUrl) syncEngine.pull().catch(() => {});
  // 启动后延迟检查更新（仅 Tauri 环境，失败静默，不打扰使用）
  if (inTauri) setTimeout(() => { checkForUpdate(false); }, 4000);
}

// ---------------- 更新日志 ----------------
const CHANGELOG = [
  ['v0.2.13', '2026-12-25', ['修复删除确认弹窗在应用内无效（今日额外删不掉）', '写字班删除留墓碑防同步复活']],
  ['v0.2.12', '2026-12-25', ['修复写字班/今日额外删除后被同步复活']],
  ['v0.2.11', '2026-12-25', ['写字班只显示不勾选']],
  ['v0.2.10', '2026-12-25', ['分区顺序：8 项清单 → 每周作业 → 写字班 → 今日额外', '长期作业改名每周作业']],
  ['v0.2.9', '2026-12-25', ['修复写字班迁移：旧兴趣班子项同步后仍残留第 1 项的问题']],
  ['v0.2.8', '2026-12-25', ['家长模式设置新增「更新日志」，可查看每版更新内容']],
  ['v0.2.7', '2026-12-25', ['兴趣班改为独立「写字班」分区，与今日额外并列；家长可改名、增删']],
  ['v0.2.6', '2026-12-25', ['今日额外只显示不勾选', '兴趣班家长可编辑增删', '设置新增重置今日勾选为默认未完成']],
  ['v0.2.5', '2026-12-25', ['修复家长模式顶栏布局', '天气今/明两行并带提示（下雨带伞等）',
    '周末第 1 项只有作业', '周一/周六新增兴趣班', '新增今日额外项（家长添加才显示）']],
  ['v0.2.4', '2026-12-25', ['日历每天彩色圆环进度', '虎泉街今/明天气', '课表自动带书',
    '长期作业单独分区（截止日期、逾期标红）']],
  ['v0.2.3', '2026-12-25', ['修复自动更新 latest.json 生成，应用内更新打通']],
  ['v0.2.2', '2026-12-25', ['修复 WebDAV 带端口地址同步', '更新源切换公开安装包仓库']],
  ['v0.2.0', '2026-12-24', ['家长/学生模式（PIN）', '每行已完成/未完成标签', '自动更新']],
  ['v0.1.0', '2026-12-24', ['Win/Mac 桌面版首发：8 项清单、子项作业、WebDAV 同步']],
];
function renderChangelog() {
  $('#changelog-body').innerHTML = CHANGELOG.map(([v, date, items]) => `
    <div class="changelog-entry">
      <div class="changelog-head"><strong>${v}</strong><span>${date}</span></div>
      <ul>${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
    </div>`).join('');
}

// ---------------- 自动更新 ----------------
// 更新源：GitHub Releases 的 latest.json（tauri.conf.json plugins.updater 配置），
// 安装包带签名校验。浏览器调试环境跳过。
let updating = false;
async function checkForUpdate(manual) {
  const us = $('#update-status');
  const say = (msg, isError = false) => {
    if (manual && us) { us.textContent = msg; us.className = isError ? 'error' : ''; }
  };
  if (!inTauri) { say('浏览器环境不支持自动更新，请在桌面应用里检查', true); return; }
  if (updating) { say('正在更新中，请稍候…'); return; }
  try {
    say('正在检查更新…');
    const { check } = await import('./vendor/plugin-updater.js');
    const update = await check();
    if (!update) { say('已是最新版本 ✓'); return; }
    const ok = await askConfirm(
      `发现新版 v${update.version}（当前 v${update.currentVersion}），现在更新吗？\n更新下载安装后应用会自动重启，数据保留。`);
    if (!ok) { say(`发现新版 v${update.version}，已取消更新`); return; }
    updating = true;
    let downloaded = 0;
    let total = 0;
    const progress = (msg) => { say(msg); if (!manual) toast(msg); };
    progress('正在下载更新…');
    await update.downloadAndInstall((event) => {
      if (event.event === 'Started') total = event.data.contentLength ?? 0;
      if (event.event === 'Progress') {
        downloaded += event.data.chunkLength;
        if (total > 0) progress(`正在下载更新… ${Math.round(downloaded / total * 100)}%`);
      }
      if (event.event === 'Finished') progress('下载完成，正在安装…');
    });
    progress('更新安装完成，正在重启…');
    const { relaunch } = await import('./vendor/plugin-process.js');
    await relaunch();
  } catch (e) {
    updating = false;
    // 自动检查失败静默；手动检查给出明确原因
    say('检查更新失败：' + (e?.message ?? String(e)), true);
  }
}

// ---------------- 事件绑定 ----------------
document.addEventListener('click', async (e) => {
  const calDay = e.target.closest('[data-cal-day]');
  if (calDay) {
    const ds = calDay.dataset.calDay;
    if (ds > todayStr()) { toast('还没到那一天'); return; }
    viewDate = ds;
    adding = null; renaming = null;
    $('#calendar-modal').classList.add('hidden');
    render();
    return;
  }
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  // 子项行内的按钮（勾选/添加）不触发行折叠
  if (action !== 'sub-row') e.stopPropagation();
  await handleAction(action, el);
});

document.addEventListener('keydown', async (e) => {
  if (e.target.matches('[data-add-input]')) {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); await confirmAdd(); }
    if (e.key === 'Escape') { adding = null; render(); }
  }
  if (e.target.matches('[data-rename-input]')) {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); await confirmRename(); }
    if (e.key === 'Escape') { renaming = null; render(); }
  }
  if (isParent() && e.target.matches('[data-fixed-input]') && e.key === 'Enter' && !e.isComposing) {
    const text = e.target.value.trim();
    if (!text) return;
    const { item: itemId, sub: subId } = e.target.dataset;
    await mutate(() => {
      const sub = findTemplateSub(itemId, subId);
      sub.details.push({ id: newId('det'), text, sort: sub.details.length });
      templateChanged();
    });
  }
});

document.addEventListener('change', async (e) => {
  const el = e.target.closest('[data-edit]');
  if (!el || !isParent()) return;
  const { edit, item: itemId, sub: subId } = el.dataset;
  await mutate(() => {
    if (edit === 'item-text') {
      const item = findTemplateItem(itemId);
      item.text = el.value.trim() || item.text;
      item.icon = [...item.text][0] ?? item.icon;
    } else if (edit === 'sub-text') {
      const sub = findTemplateSub(itemId, subId);
      sub.text = el.value.trim() || sub.text;
    } else if (edit === 'sub-kind') {
      findTemplateSub(itemId, subId).kind = el.checked ? 'subject' : 'check';
    } else if (edit === 'sub-details') {
      findTemplateSub(itemId, subId).hasDetails = el.checked;
    } else if (edit === 'sub-mirror') {
      const sub = findTemplateSub(itemId, subId);
      sub.mirrorHomework = el.checked;
      if (el.checked) sub.hasDetails = true;
    }
    templateChanged();
  });
});

// 自我评语：本地草稿 + 防抖保存，组字期间不保存
let reviewTimer = null;
let composing = false;
const reviewEl = $('#review-input');
reviewEl.addEventListener('compositionstart', () => { composing = true; });
reviewEl.addEventListener('compositionend', () => {
  composing = false;
  reviewEl.dispatchEvent(new Event('input'));
});
reviewEl.addEventListener('input', () => {
  if (composing || !isToday() || isParent()) return;
  clearTimeout(reviewTimer);
  reviewTimer = setTimeout(async () => {
    await mutate(() => {
      const day = viewDay();
      day.review = reviewEl.value;
      day.reviewUpdatedAt = Date.now();
      day.updatedAt = Date.now();
    }, { rerender: false });
  }, 600);
});

$('#btn-parent').addEventListener('click', async () => {
  if (!isToday() || !isParent()) return;
  await mutate(() => {
    const day = viewDay();
    day.parentAt = day.parentAt ? null : Date.now();
    day.parentUpdatedAt = Date.now();
    day.updatedAt = Date.now();
  });
});

$('#btn-back-today').addEventListener('click', () => {
  viewDate = todayStr();
  render();
});
$('#btn-calendar').addEventListener('click', () => {
  calCursor = new Date(); calCursor.setDate(1);
  renderCalendar();
  $('#calendar-modal').classList.remove('hidden');
});
$('#cal-close').addEventListener('click', () => $('#calendar-modal').classList.add('hidden'));
$('#cal-prev').addEventListener('click', () => { calCursor.setMonth(calCursor.getMonth() - 1); renderCalendar(); });
$('#cal-next').addEventListener('click', () => { calCursor.setMonth(calCursor.getMonth() + 1); renderCalendar(); });
$('#btn-edit').addEventListener('click', () => {
  if (!isParent()) return;
  editing = !editing; render();
});
$('#btn-sync').addEventListener('click', async () => {
  if (!settings.webdavUrl) {
    if (isParent()) { toast('先在设置里填写 WebDAV'); openSettings(); }
    else toast('同步还没配置，请家长在家长模式里设置');
    return;
  }
  try { await syncEngine.push(); toast('同步完成 ✓'); }
  catch (e) { toast('同步失败：' + (e?.message ?? String(e))); }
});

// 设置
function openSettings() {
  if (!isParent()) return;
  $('#set-url').value = settings.webdavUrl;
  $('#set-user').value = settings.username;
  $('#set-pass').value = settings.password;
  $('#set-dir').value = settings.remoteDir;
  $('#set-lat').value = settings.weatherLat ?? '';
  $('#set-lon').value = settings.weatherLon ?? '';
  renderSyncStatus();
  $('#settings-modal').classList.remove('hidden');
}
async function saveSettingsFromForm() {
  settings = {
    ...settings,
    webdavUrl: $('#set-url').value.trim(),
    username: $('#set-user').value.trim(),
    password: $('#set-pass').value,
    remoteDir: $('#set-dir').value.trim() || 'dailylist',
    weatherLat: $('#set-lat').value.trim() || '30.519',
    weatherLon: $('#set-lon').value.trim() || '114.347',
  };
  loadWeather();
  await persist();
  renderSyncStatus();
}
$('#btn-settings').addEventListener('click', openSettings);
$('#btn-reset-today')?.addEventListener('click', async () => {
  if (!isParent()) return;
  if (!(await askConfirm('把今日所有勾选重置为默认未完成？作业条目和额外项内容保留。'))) return;
  await mutate(() => {
    const now = Date.now();
    const day = ensureDay(data, todayStr());
    for (const item of day.items) {
      item.done = false; item.updatedAt = now;
      for (const sub of item.subs) {
        sub.done = false; sub.updatedAt = now;
        for (const leaf of [...(sub.entries ?? []), ...(sub.details ?? [])]) {
          leaf.done = false; leaf.updatedAt = now;
        }
      }
    }
    if (day.interestClass) { day.interestClass.done = false; day.interestClass.updatedAt = now; }
    day.parentAt = null; day.parentUpdatedAt = now; day.updatedAt = now;
  });
  toast('今日已重置为默认未完成');
});
$('#btn-changelog')?.addEventListener('click', () => {
  if (!isParent()) return;
  renderChangelog();
  $('#changelog-modal').classList.remove('hidden');
});
$('#changelog-close')?.addEventListener('click', () =>
  $('#changelog-modal').classList.add('hidden'));
$('#settings-close').addEventListener('click', async () => {
  await saveSettingsFromForm();
  $('#settings-modal').classList.add('hidden');
});
$('#btn-test-conn').addEventListener('click', async () => {
  await saveSettingsFromForm();
  const ss = $('#settings-status');
  ss.textContent = '正在测试连接…'; ss.className = '';
  try {
    const r = await syncEngine.testConnection();
    ss.textContent = r.note + ' ✓';
  } catch (e) {
    ss.textContent = '测试失败：' + (e?.message ?? String(e));
    ss.className = 'error';
  }
});
$('#btn-sync-now').addEventListener('click', async () => {
  await saveSettingsFromForm();
  try { await syncEngine.push(); toast('同步完成 ✓'); }
  catch (e) { toast('同步失败：' + (e?.message ?? String(e))); }
});
$('#btn-check-update').addEventListener('click', () => { checkForUpdate(true); });
$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `每日清单数据_${todayStr()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const imported = JSON.parse(await file.text());
    if (imported?.version !== 1 || !imported.template || !imported.days) {
      throw new Error('文件格式不对');
    }
    data = mergeData(data, imported);
    ensureDay(data, todayStr());
    refreshMirror(data.days[todayStr()]);
    deriveDone(data);
    await persist();
    schedulePush();
    render();
    toast('导入并合并完成 ✓');
  } catch (err) {
    toast('导入失败：' + err.message);
  }
  e.target.value = '';
});

// ---------------- 家长 / 学生模式事件 ----------------
function openPinModal() {
  $('#pin-input').value = '';
  $('#pin-error').textContent = '';
  $('#pin-modal').classList.remove('hidden');
  $('#pin-input').focus();
}
function closePinModal() {
  $('#pin-modal').classList.add('hidden');
}
async function confirmPin() {
  const input = $('#pin-input');
  try {
    const hash = await sha256Hex(input.value);
    if (hash === (settings.pinHash ?? DEFAULT_PIN_HASH)) {
      closePinModal();
      enterParentMode();
    } else {
      $('#pin-error').textContent = 'PIN 不对，再试一次';
      input.select();
    }
  } catch (e) {
    $('#pin-error').textContent = e?.message ?? String(e);
  }
}
$('#btn-mode').addEventListener('click', openPinModal);
$('#btn-exit-parent').addEventListener('click', () => exitParentMode(false));
$('#pin-confirm').addEventListener('click', confirmPin);
$('#pin-cancel').addEventListener('click', closePinModal);
$('#pin-close').addEventListener('click', closePinModal);
$('#pin-input').addEventListener('keydown', async (e) => {
  if (e.key === 'Enter') { e.preventDefault(); await confirmPin(); }
  if (e.key === 'Escape') closePinModal();
});

// 修改 PIN（家长模式设置内）
$('#btn-change-pin').addEventListener('click', async () => {
  if (!isParent()) return;
  const status = $('#pin-change-status');
  const pin1 = $('#set-pin1').value;
  const pin2 = $('#set-pin2').value;
  if (!pin1) { status.textContent = '新 PIN 不能为空'; status.className = 'error'; return; }
  if (pin1 !== pin2) { status.textContent = '两次输入的新 PIN 不一致'; status.className = 'error'; return; }
  try {
    settings.pinHash = await sha256Hex(pin1);
    await persist();
    $('#set-pin1').value = '';
    $('#set-pin2').value = '';
    status.textContent = 'PIN 已修改 ✓ 下次进家长模式用新 PIN';
    status.className = '';
  } catch (e) {
    status.textContent = e?.message ?? String(e);
    status.className = 'error';
  }
});

// 家长模式闲置计时：点击 / 按键重置
document.addEventListener('click', resetIdleTimer);
document.addEventListener('keydown', resetIdleTimer);

init();
