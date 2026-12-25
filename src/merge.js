// merge.js — 多端数据合并（纯函数，无副作用，可在 Node 里直接测）
//
// 数据格式（version 1，Win / iPad 共用）：
// {
//   version: 1,
//   template: { updatedAt, items: [TemplateItem] },
//   days: { "YYYY-MM-DD": DayRecord }
// }
// TemplateItem: { id, text, icon, color, bg, accent, sort, subs: [TemplateSub] }
// TemplateSub:  { id, text, kind:'check'|'subject', hasDetails, mirrorHomework,
//                 sort, details: [{ id, text, sort }] }        // details = 固定细节
// DayRecord:    { updatedAt, review, reviewUpdatedAt, parentAt, parentUpdatedAt,
//                 items: [DayItem] }
// DayItem:      TemplateItem 字段 + { done, updatedAt, subs: [DaySub] }
// DaySub:       TemplateSub 字段 + { done, updatedAt,
//                 entries: [{ id, text, done, updatedAt, deleted }],
//                 details: [{ id, text, done, source:'fixed'|'today'|'mirror',
//                             updatedAt, deleted }] }
//
// 合并规则：
// - template 整体按 updatedAt 新者胜（模板编辑是整表操作，避免逐字段拼出怪状态）
// - days 按日期并集；同一天内 items/subs 按 id 对齐逐层合并
// - entries/details 按 id 合并，updatedAt 新者胜，deleted 墓碑保留不丢
// - review / parentAt 按各自时间戳新者胜
// - done：有子项/条目时由下层推导；无下层时按该实体 updatedAt 新者胜
// 核心场景：家长在 PC 给某天加作业、孩子在 iPad 同一天勾选，合并后两边都不丢。

function clone(x) {
  return x === undefined ? undefined : JSON.parse(JSON.stringify(x));
}

function newer(a, b) {
  // 返回 updatedAt 较新的一方；相等取 a（本地优先，结果稳定）
  return (b?.updatedAt ?? 0) > (a?.updatedAt ?? 0) ? b : a;
}

function mergeEntityList(aList = [], bList = [], mergeOne) {
  const byId = new Map();
  for (const e of aList) byId.set(e.id, clone(e));
  for (const e of bList) {
    if (byId.has(e.id)) byId.set(e.id, mergeOne(byId.get(e.id), clone(e)));
    else byId.set(e.id, clone(e));
  }
  return [...byId.values()].sort((x, y) => (x.sort ?? 0) - (y.sort ?? 0));
}

// entries / details：整条记录按 updatedAt 新者胜（text/done/deleted 一起走）
function mergeLeaf(a, b) {
  return clone(newer(a, b));
}

function mergeSub(a, b) {
  const win = newer(a, b);
  const entries = mergeEntityList(a.entries, b.entries, mergeLeaf);
  const details = mergeEntityList(a.details, b.details, mergeLeaf);
  return {
    ...clone(win),
    entries,
    details,
    // done 先取新者，deriveDone 会在有条目时按条目重算
    done: win.done,
    updatedAt: Math.max(a.updatedAt ?? 0, b.updatedAt ?? 0),
  };
}

function mergeItem(a, b) {
  const win = newer(a, b);
  const subs = mergeEntityList(a.subs, b.subs, mergeSub);
  return {
    ...clone(win),
    subs,
    done: win.done,
    updatedAt: Math.max(a.updatedAt ?? 0, b.updatedAt ?? 0),
  };
}

function mergeDay(a, b) {
  if (!a) return clone(b);
  if (!b) return clone(a);
  const reviewWin = (b.reviewUpdatedAt ?? 0) > (a.reviewUpdatedAt ?? 0) ? b : a;
  const parentWin = (b.parentUpdatedAt ?? 0) > (a.parentUpdatedAt ?? 0) ? b : a;
  return {
    updatedAt: Math.max(a.updatedAt ?? 0, b.updatedAt ?? 0),
    review: reviewWin.review ?? '',
    reviewUpdatedAt: reviewWin.reviewUpdatedAt ?? 0,
    parentAt: parentWin.parentAt ?? null,
    parentUpdatedAt: parentWin.parentUpdatedAt ?? 0,
    items: mergeEntityList(a.items, b.items, mergeItem),
    extras: mergeEntityList(a.extras ?? [], b.extras ?? [], mergeLeaf),
    interestClass: clone(newer(a.interestClass, b.interestClass) ??
      { present: false, name: '写字班', done: false, updatedAt: 0 }),
  };
}

export function activeLeaves(list = []) {
  return list.filter((e) => !e.deleted);
}

// 按下层状态推导 sub.done / item.done（原地修改传入的 data 并返回）
export function deriveDone(data) {
  for (const day of Object.values(data.days ?? {})) {
    for (const item of day.items ?? []) {
      for (const sub of item.subs ?? []) {
        const entries = activeLeaves(sub.entries);
        const details = activeLeaves(sub.details);
        if (sub.kind === 'subject') {
          if (entries.length > 0) sub.done = entries.every((e) => e.done);
          // 无条目时 sub.done 是「今天没作业」手动标记，保持原值
        } else if (sub.hasDetails) {
          if (details.length > 0) sub.done = details.every((d) => d.done);
          // 无细节时保持手动标记
        }
        // 普通 check 子项：done 为手动值
      }
      const activeSubs = (item.subs ?? []).filter((s) => !s.deleted);
      if (activeSubs.length > 0) {
        item.done = activeSubs.every((s) => s.done);
      }
    }
  }
  return data;
}

// 长期作业：顶层列表按 id 合并，updatedAt 新者胜，deleted 墓碑保留
export function mergeLongTerm(aList = [], bList = []) {
  return mergeEntityList(aList, bList, mergeLeaf);
}

export function mergeData(local, remote) {
  if (!local) return deriveDone(clone(remote));
  if (!remote) return deriveDone(clone(local));
  const template = clone(newer(local.template, remote.template));
  const days = {};
  const dates = new Set([
    ...Object.keys(local.days ?? {}),
    ...Object.keys(remote.days ?? {}),
  ]);
  for (const date of dates) {
    days[date] = mergeDay(local.days?.[date], remote.days?.[date]);
  }
  const longTerm = mergeLongTerm(local.longTerm ?? [], remote.longTerm ?? []);
  return deriveDone({ version: 1, template, days, longTerm });
}
