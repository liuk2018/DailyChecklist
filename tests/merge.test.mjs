import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeData, deriveDone } from '../src/merge.js';
import { emptyData, ensureDay, refreshMirror } from '../src/model.js';

const DATE = '2026-12-21';

function baseData() {
  const data = emptyData(1000);
  ensureDay(data, DATE, 1000);
  return data;
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const item8 = (data) => data.days[DATE].items[7];
const chinese = (data) => item8(data).subs[0];

test('同日双端改动合并：PC 加作业 + iPad 勾选，两边都不丢', () => {
  const pc = baseData();
  const ipad = clone(pc);

  // PC（家长）给语文加两条作业
  chinese(pc).entries.push(
    { id: 'entry-a', text: '背课文', done: false, updatedAt: 2000, deleted: false },
    { id: 'entry-b', text: '抄写生字', done: false, updatedAt: 2001, deleted: false },
  );
  pc.days[DATE].updatedAt = 2001;

  // iPad（孩子）勾了第 2 项和书本子项的语文书
  const item2 = ipad.days[DATE].items[1];
  item2.done = true; item2.updatedAt = 3000;
  const bookDetail = ipad.days[DATE].items[0].subs[0].details
    .find((d) => d.text === '语文书');
  bookDetail.done = true; bookDetail.updatedAt = 3001;
  ipad.days[DATE].updatedAt = 3001;

  const merged = mergeData(pc, ipad);
  assert.equal(chinese(merged).entries.length, 2, 'PC 加的作业保留');
  assert.equal(merged.days[DATE].items[1].done, true, 'iPad 勾的第 2 项保留');
  const mergedBook = merged.days[DATE].items[0].subs[0].details
    .find((d) => d.text === '语文书');
  assert.equal(mergedBook.done, true, 'iPad 勾的语文书保留');
});

test('同一条作业双端改：updatedAt 新者胜', () => {
  const a = baseData();
  chinese(a).entries.push(
    { id: 'e1', text: '背课文', done: false, updatedAt: 2000, deleted: false });
  const b = clone(a);
  chinese(b).entries[0].done = true;
  chinese(b).entries[0].updatedAt = 5000;

  const merged = mergeData(a, b);
  assert.equal(chinese(merged).entries[0].done, true);
  // 反向合并结果一致
  assert.equal(chinese(mergeData(b, a)).entries[0].done, true);
});

test('墓碑删除：删除后合并旧数据不复活', () => {
  const a = baseData();
  chinese(a).entries.push(
    { id: 'e1', text: '背课文', done: false, updatedAt: 2000, deleted: false });
  const b = clone(a);
  chinese(b).entries[0].deleted = true;
  chinese(b).entries[0].updatedAt = 6000;

  const merged = mergeData(a, b);
  const entry = chinese(merged).entries.find((e) => e.id === 'e1');
  assert.equal(entry.deleted, true, '墓碑保留');
  // 科目无有效条目时不自动完成（手动标记为 false）
  assert.equal(chinese(merged).done, false);
});

test('模板整体新者胜', () => {
  const a = baseData();
  const b = clone(a);
  b.template.items[0].text = '改过的第一项';
  b.template.updatedAt = 9000;
  assert.equal(mergeData(a, b).template.items[0].text, '改过的第一项');
  assert.equal(mergeData(b, a).template.items[0].text, '改过的第一项');
});

test('review / parentAt 按各自时间戳合并', () => {
  const a = baseData();
  a.days[DATE].review = '旧评语'; a.days[DATE].reviewUpdatedAt = 2000;
  a.days[DATE].parentAt = 8000; a.days[DATE].parentUpdatedAt = 8000;
  const b = clone(a);
  b.days[DATE].review = '新评语'; b.days[DATE].reviewUpdatedAt = 7000;
  b.days[DATE].parentAt = null; b.days[DATE].parentUpdatedAt = 3000;

  const merged = mergeData(a, b);
  assert.equal(merged.days[DATE].review, '新评语');
  assert.equal(merged.days[DATE].parentAt, 8000, '家长确认取较新的一边');
});

test('不同日期并集，历史不丢', () => {
  const a = baseData();
  const b = clone(a);
  ensureDay(b, '2026-12-20', 500);
  const merged = mergeData(a, b);
  assert.ok(merged.days['2026-12-20']);
  assert.ok(merged.days[DATE]);
});

test('父项自动完成推导：子项全勾 → 大项完成', () => {
  const data = baseData();
  const item1 = data.days[DATE].items[0];
  for (const sub of item1.subs) {
    for (const d of sub.details) d.done = true;
    sub.done = true; // 作业子项无镜像时手动标记
  }
  deriveDone(data);
  assert.equal(item1.done, true);
  // 取消一个细节 → 子项和大项自动回退
  item1.subs[0].details[0].done = false;
  deriveDone(data);
  assert.equal(item1.subs[0].done, false);
  assert.equal(item1.done, false);
});

test('作业镜像：科目条目镜像到作业子项，勾选独立，删除留墓碑', () => {
  const data = baseData();
  chinese(data).entries.push(
    { id: 'e1', text: '背课文', done: false, updatedAt: 2000, deleted: false });
  refreshMirror(data.days[DATE], 2000);
  const homeworkSub = data.days[DATE].items[0].subs[1];
  const mirror = homeworkSub.details.find((d) => d.source === 'mirror');
  assert.equal(mirror.text, '语文·背课文');
  assert.equal(mirror.id, 'mirror:e1');

  // 勾镜像（装进书包）不影响第 8 项条目
  mirror.done = true;
  assert.equal(chinese(data).entries[0].done, false);

  // 删作业条目 → 镜像变墓碑
  chinese(data).entries[0].deleted = true;
  chinese(data).entries[0].updatedAt = 3000;
  refreshMirror(data.days[DATE], 3000);
  assert.equal(homeworkSub.details.find((d) => d.id === 'mirror:e1').deleted, true);
});
