// model.js — 默认模板、每日快照生成、作业镜像、模板变更同步到今天

import { deriveDone, activeLeaves } from './merge.js';

export function newId(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function todayStr(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 8 个大项定稿：顺序、图标字、配色（color 文字 / bg 行底 / accent 编号圆）
const DEFAULT_ITEMS = [
  { icon: '书', text: '是否带齐书本、作业和文具', color: '#E65100', bg: '#FFF3E0', accent: '#FF8A65' },
  { icon: '听', text: '是否认真听讲、做笔记', color: '#0277BD', bg: '#E3F2FD', accent: '#4FC3F7' },
  { icon: '纪', text: '是否遵守课堂纪律', color: '#C2185B', bg: '#FCE4EC', accent: '#F06292' },
  { icon: '记', text: '是否认真记录每日作业', color: '#7B1FA2', bg: '#F3E5F5', accent: '#BA68C8' },
  { icon: '作', text: '是否按时完成课堂作业', color: '#2E7D32', bg: '#E8F5E9', accent: '#81C784' },
  { icon: '收', text: '下课是否及时收好文具', color: '#F9A825', bg: '#FFFDE7', accent: '#FFD54F' },
  { icon: '包', text: '放学前是否提前收拾好书包', color: '#00695C', bg: '#E0F2F1', accent: '#4DB6AC' },
  { icon: '核', text: '核对完成课后作业', color: '#283593', bg: '#E8EAF6', accent: '#5C6BC0' },
];

const PALETTE = DEFAULT_ITEMS.map(({ color, bg, accent }) => ({ color, bg, accent }));
export function paletteFor(index) {
  return PALETTE[index % PALETTE.length];
}

function sub(id, text, kind, opts = {}) {
  return {
    id,
    text,
    kind,
    hasDetails: !!opts.hasDetails,
    mirrorHomework: !!opts.mirrorHomework,
    sort: opts.sort ?? 0,
    details: (opts.details ?? []).map(([detId, t], i) => ({ id: detId, text: t, sort: i })),
  };
}

// 默认模板用确定性 ID：两台设备首次启动各自生成模板时 ID 一致，
// 同步合并不会把 8 个大项重复成 16 个。用户新增的实体才用随机 ID。
export function defaultTemplate(now = Date.now()) {
  const items = DEFAULT_ITEMS.map((d, i) => ({
    id: `item-${i + 1}`,
    ...d,
    sort: i,
    subs: [],
  }));
  items[0].subs = [
    sub('sub-1-1', '书本', 'check', {
      sort: 0, hasDetails: true,
      details: [['det-book-cn', '语文书'], ['det-book-math', '数学书']],
    }),
    sub('sub-1-2', '作业', 'check', { sort: 1, hasDetails: true, mirrorHomework: true }),
    sub('sub-1-3', '文具', 'check', {
      sort: 2, hasDetails: true,
      details: [['det-pencil', '铅笔'], ['det-eraser', '橡皮'], ['det-ruler', '尺子']],
    }),
  ];
  items[7].subs = [
    sub('sub-8-1', '语文作业', 'subject', { sort: 0 }),
    sub('sub-8-2', '数学作业', 'subject', { sort: 1 }),
    sub('sub-8-3', '英语作业', 'subject', { sort: 2 }),
  ];
  return { updatedAt: now, items };
}

export function emptyData(now = Date.now()) {
  return { version: 1, template: defaultTemplate(now), days: {} };
}

// 由模板生成某天的快照（固定细节每天出现、未勾；作业条目为空）
export function makeDay(template, now = Date.now()) {
  return {
    updatedAt: now,
    review: '',
    reviewUpdatedAt: 0,
    parentAt: null,
    parentUpdatedAt: 0,
    items: template.items.map((item) => ({
      ...structuredClone(item),
      done: false,
      updatedAt: now,
      subs: item.subs.map((s) => ({
        ...structuredClone(s),
        done: false,
        updatedAt: now,
        entries: [],
        details: s.details.map((d) => ({
          id: d.id, text: d.text, sort: d.sort,
          done: false, source: 'fixed', updatedAt: now, deleted: false,
        })),
      })),
    })),
  };
}

// 模板改动后同步到「今天」的快照：结构以模板为准，勾选/条目状态按 id 保留。
// 历史日期不调用此函数，快照不变。
export function syncDayWithTemplate(day, template, now = Date.now()) {
  const oldItems = new Map(day.items.map((i) => [i.id, i]));
  day.items = template.items.map((tItem) => {
    const old = oldItems.get(tItem.id);
    const oldSubs = new Map((old?.subs ?? []).map((s) => [s.id, s]));
    return {
      ...structuredClone(tItem),
      done: old?.done ?? false,
      updatedAt: old?.updatedAt ?? now,
      subs: tItem.subs.map((tSub) => {
        const oldSub = oldSubs.get(tSub.id);
        const oldDetails = new Map((oldSub?.details ?? []).map((d) => [d.id, d]));
        const fixed = tSub.details.map((d) => {
          const prev = oldDetails.get(d.id);
          return {
            id: d.id, text: d.text, sort: d.sort,
            done: prev?.done ?? false, source: 'fixed',
            updatedAt: prev?.updatedAt ?? now, deleted: false,
          };
        });
        const kept = (oldSub?.details ?? []).filter((d) => d.source !== 'fixed');
        return {
          ...structuredClone(tSub),
          done: oldSub?.done ?? false,
          updatedAt: oldSub?.updatedAt ?? now,
          entries: oldSub?.entries ?? [],
          details: [...fixed, ...kept],
        };
      }),
    };
  });
  day.updatedAt = now;
  return day;
}

// 作业镜像：把当天全部科目作业条目镜像到 mirrorHomework 子项的 details 里。
// 镜像 id 确定性生成（mirror:<entryId>），多端对齐合并；勾选（已装进书包）独立保留。
export function refreshMirror(day, now = Date.now()) {
  const homework = []; // {entryId, label}
  for (const item of day.items) {
    for (const s of item.subs) {
      if (s.kind !== 'subject') continue;
      const subject = s.text.replace(/作业$/, '');
      for (const e of activeLeaves(s.entries)) {
        homework.push({ entryId: e.id, label: `${subject}·${e.text}` });
      }
    }
  }
  const wanted = new Map(homework.map((h) => [`mirror:${h.entryId}`, h.label]));
  for (const item of day.items) {
    for (const s of item.subs) {
      if (!s.mirrorHomework) continue;
      const existing = new Map(s.details.map((d) => [d.id, d]));
      const next = [];
      let sort = 0;
      for (const [id, label] of wanted) {
        const prev = existing.get(id);
        next.push(prev
          ? { ...prev, text: label, sort: sort++, deleted: false }
          : { id, text: label, sort: sort++, done: false, source: 'mirror', updatedAt: now, deleted: false });
        existing.delete(id);
      }
      // 镜像源已删除的条目：留墓碑，保证多端合并时不复活
      for (const d of existing.values()) {
        if (d.source === 'mirror' && !d.deleted) {
          next.push({ ...d, deleted: true, updatedAt: now });
        } else if (d.source !== 'mirror') {
          next.push(d); // 固定/手动条目原样保留（排序在镜像之后由渲染层处理）
        } else {
          next.push(d); // 已是墓碑，保留
        }
      }
      s.details = next;
    }
  }
  return day;
}

// 某天完成数 / 总数（按大项）
export function dayProgress(day) {
  if (!day) return { done: 0, total: 0 };
  const total = day.items.length;
  const done = day.items.filter((i) => i.done).length;
  return { done, total };
}

export function ensureDay(data, dateStr, now = Date.now()) {
  if (!data.days[dateStr]) {
    data.days[dateStr] = makeDay(data.template, now);
    refreshMirror(data.days[dateStr], now);
  }
  return data.days[dateStr];
}

export { deriveDone };
