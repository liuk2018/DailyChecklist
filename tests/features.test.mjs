import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultTemplate, makeDay, timetableExtras, importEntryId, emptyData } from '../src/model.js';
import { mergeData } from '../src/merge.js';

const bookDetails = (dateStr) => {
  const day = makeDay(defaultTemplate(1000), dateStr, 1000);
  return day.items[0].subs[0].details.filter((d) => !d.deleted).map((d) => d.text);
};

test('课表带书：周一英语、周二科学/道法/排箫、周三英语/美术、周四道法/排箫/科学、周五无额外', () => {
  // 2026-12-21 周一 ... 2026-12-25 周五
  assert.deepEqual(bookDetails('2026-12-21'), ['语文书', '数学书', '英语书', '英语作业']);
  assert.deepEqual(bookDetails('2026-12-22'), ['语文书', '数学书', '科学书', '道德与法治书', '排箫']);
  assert.deepEqual(bookDetails('2026-12-23'), ['语文书', '数学书', '英语书', '英语作业', '彩笔', '画本']);
  assert.deepEqual(bookDetails('2026-12-24'), ['语文书', '数学书', '道德与法治书', '排箫', '科学书']);
  assert.deepEqual(bookDetails('2026-12-25'), ['语文书', '数学书']);
  assert.deepEqual(bookDetails('2026-12-26'), []); // 周六无书本子项
});

test('课表细节 id 确定性：两台设备同日生成一致', () => {
  const a = timetableExtras('2026-12-22').map((d) => d.id);
  const b = timetableExtras('2026-12-22').map((d) => d.id);
  assert.deepEqual(a, b);
});

test('导入 id 确定性：同内容同 id，不同内容不同 id', () => {
  assert.equal(importEntryId('2026-12-24', 'sub-8-1', '读课23三遍'),
               importEntryId('2026-12-24', 'sub-8-1', '读课23三遍'));
  assert.notEqual(importEntryId('2026-12-24', 'sub-8-1', '读课23三遍'),
                  importEntryId('2026-12-24', 'sub-8-1', '读课24三遍'));
});

test('长期作业合并：双端添加不丢、勾选新者胜、墓碑不复活', () => {
  const base = emptyData(1000);
  const lt = (id, done, updatedAt, deleted = false) => ({
    id, subject: '语文', text: '读一本书', assignedDate: '2026-12-25',
    dueDate: '2026-12-30', done, updatedAt, deleted });
  const a = { ...base, longTerm: [lt('lt-1', true, 2000)] };
  const b = { ...base, longTerm: [lt('lt-1', false, 1000), lt('lt-2', false, 1500)] };
  const m = mergeData(a, b);
  assert.equal(m.longTerm.length, 2);
  assert.equal(m.longTerm.find((e) => e.id === 'lt-1').done, true);
  const c = { ...base, longTerm: [lt('lt-1', true, 3000, true)] };
  const m2 = mergeData(m, c);
  assert.equal(m2.longTerm.find((e) => e.id === 'lt-1').deleted, true);
});

test('旧数据无 longTerm 字段：合并后补齐为空数组', () => {
  const old = emptyData(1000); delete old.longTerm;
  const m = mergeData(old, emptyData(1000));
  assert.deepEqual(m.longTerm, []);
});

test('周末第1项只有作业；写字班独立项周一/周六默认有', () => {
  const subs = (d) => makeDay(defaultTemplate(1000), d, 1000).items[0].subs.map((s) => s.text);
  assert.deepEqual(subs('2026-12-26'), ['作业']); // 周六
  assert.deepEqual(subs('2026-12-27'), ['作业']); // 周日
  assert.deepEqual(subs('2026-12-21'), ['书本', '作业', '文具']); // 周一
  const ic = (d) => makeDay(defaultTemplate(1000), d, 1000).interestClass;
  assert.equal(ic('2026-12-21').present, true);  // 周一
  assert.equal(ic('2026-12-26').present, true);  // 周六
  assert.equal(ic('2026-12-25').present, false); // 周五
  assert.equal(ic('2026-12-21').name, '写字班');
  assert.equal(ic('2026-12-21').done, false);
});

test('写字班合并：改名/勾选按 updatedAt 新者胜', () => {
  const tpl = defaultTemplate(1000);
  const dayA = makeDay(tpl, '2026-12-21', 1000);
  dayA.interestClass = { present: true, name: '书法班', done: true, updatedAt: 2000 };
  const dayB = makeDay(tpl, '2026-12-21', 1000);
  const m = mergeData({ version: 1, template: tpl, days: { '2026-12-21': dayA }, longTerm: [] },
                      { version: 1, template: tpl, days: { '2026-12-21': dayB }, longTerm: [] });
  assert.equal(m.days['2026-12-21'].interestClass.name, '书法班');
  assert.equal(m.days['2026-12-21'].interestClass.done, true);
});

test('今日额外项合并：双端不丢、勾选新者胜', () => {
  const tpl = defaultTemplate(1000);
  const dayA = makeDay(tpl, '2026-12-25', 1000);
  dayA.extras = [{ id: 'extra-1', text: '玩会多邻国', done: true, updatedAt: 2000, deleted: false }];
  const dayB = makeDay(tpl, '2026-12-25', 1000);
  dayB.extras = [{ id: 'extra-1', text: '玩会多邻国', done: false, updatedAt: 1000, deleted: false },
                 { id: 'extra-2', text: '看会电视', done: false, updatedAt: 1500, deleted: false }];
  const m = mergeData({ version: 1, template: tpl, days: { '2026-12-25': dayA }, longTerm: [] },
                      { version: 1, template: tpl, days: { '2026-12-25': dayB }, longTerm: [] });
  const extras = m.days['2026-12-25'].extras;
  assert.equal(extras.length, 2);
  assert.equal(extras.find((e) => e.id === 'extra-1').done, true);
});
