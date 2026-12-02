import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCnDate, parseDateRange, toIso } from '../scripts/lib/dates.ts';

test('parseCnDate：斜杠日期带时间', () => {
  assert.deepEqual(parseCnDate('2026/11/30 10:00'), { y: 2026, m: 11, d: 30, hh: 10, mm: 0 });
});

test('parseCnDate：中文年月日', () => {
  assert.deepEqual(parseCnDate('2026年12月1日 10:00'), { y: 2026, m: 12, d: 1, hh: 10, mm: 0 });
});

test('parseCnDate：无年份', () => {
  assert.deepEqual(parseCnDate('12/01 18:00', 2026), { y: 2026, m: 12, d: 1, hh: 18, mm: 0 });
});

test('parseDateRange：波浪号区间', () => {
  const r = parseDateRange('活动时间：2026/11/30 10:00 ~ 2026/12/14 03:59');
  assert.equal(r.start, '2026-11-30T10:00:00+08:00');
  assert.equal(r.end, '2026-12-14T03:59:00+08:00');
});

test('parseDateRange：中文连字符区间', () => {
  const r = parseDateRange('2026年12月1日-2026年12月31日23:59');
  assert.equal(r.start, '2026-12-01T00:00:00+08:00');
  assert.equal(r.end, '2026-12-31T23:59:00+08:00');
});

test('parseDateRange：至字区间', () => {
  const r = parseDateRange('2026/11/20 12:00 至 2026/12/04 03:59');
  assert.equal(r.start, '2026-11-20T12:00:00+08:00');
  assert.equal(r.end, '2026-12-04T03:59:00+08:00');
});

test('parseDateRange：只有开始时间', () => {
  const r = parseDateRange('开始时间：2026/12/01 10:00');
  assert.equal(r.start, '2026-12-01T10:00:00+08:00');
  assert.equal(r.end, null);
});

test('parseDateRange：版本更新维护前（无结束）', () => {
  const r = parseDateRange('活动时间2026/10/01 12:00（服务器时间） - 版本更新维护前');
  assert.equal(r.start, '2026-10-01T12:00:00+08:00');
  assert.equal(r.end, null);
});

test('toIso 补零', () => {
  assert.equal(toIso({ y: 2026, m: 1, d: 2, hh: 3, mm: 4 }), '2026-01-02T03:04:00+08:00');
});
