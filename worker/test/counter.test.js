import test from 'node:test';
import assert from 'node:assert/strict';
import { CallCounter, clientKey, DAILY_LIMIT } from '../src/counter.js';

// Durable Object の保存領域の代わり
function fakeStorage() {
  const data = new Map();
  let alarm = null;
  return {
    data,
    writes: 0,
    get: async (k) => structuredClone(data.get(k)),
    async put(k, v) { this.writes += 1; data.set(k, structuredClone(v)); },
    deleteAll: async () => data.clear(),
    getAlarm: async () => alarm,
    setAlarm: async (t) => { alarm = t; },
    fire() { alarm = null; },
  };
}
const at = (storage, now) => new CallCounter({ storage }, {}, () => now);
const hit = async (storage, now) => (await at(storage, now).fetch()).status;

test('60 秒に 10 回まで。11 回目は 429（毎回メモリが消えても数え続ける）', async () => {
  const s = fakeStorage();
  for (let i = 0; i < 10; i += 1) assert.equal(await hit(s, 1000 + i), 204);
  assert.equal(await hit(s, 1010), 429);
  assert.equal(await hit(s, 60_999), 429);
  assert.equal(s.writes, 10, '断った呼び出しでは書き込まない');
});

test('60 秒たった分だけ、また使える（区切りをまたいだ 20 連続は通さない）', async () => {
  const s = fakeStorage();
  await hit(s, 0);
  for (let i = 0; i < 9; i += 1) assert.equal(await hit(s, 59_000), 204);
  assert.equal(await hit(s, 60_000), 204);
  assert.equal(await hit(s, 60_001), 429);
  assert.equal(await hit(s, 119_000), 204);
});

test('使われなくなったら記録を消す。使用中なら消さずに延ばす', async () => {
  const s = fakeStorage();
  await hit(s, 0);
  assert.equal(await s.getAlarm(), 60_000);
  await hit(s, 30_000);
  s.fire();
  await at(s, 60_000).alarm();
  assert.equal(s.data.size, 1);
  assert.equal(await s.getAlarm(), 90_000);
  s.fire();
  await at(s, 90_000).alarm();
  assert.equal(s.data.size, 0);
  assert.equal(await s.getAlarm(), null);
});

test('1 日の合計は 100 回まで。日本時間の 0 時に戻る', async () => {
  const s = fakeStorage();
  const day = async (iso) => (await at(s, Date.parse(iso)).fetch(new Request('https://counter/daily'))).status;
  assert.equal(DAILY_LIMIT, 100);
  for (let i = 0; i < 100; i += 1) assert.equal(await day('2026-12-24T09:00:00+09:00'), 204);
  assert.equal(await day('2026-12-24T23:59:59+09:00'), 429);
  assert.equal(s.writes, 100);
  assert.equal(await day('2026-12-25T00:00:00+09:00'), 204);
});

test('IPv4 はそのまま、IPv6 は同じ回線（/64）をまとめて数える', () => {
  assert.equal(clientKey('203.0.113.7'), '203.0.113.7');
  assert.equal(clientKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(clientKey('2001:0DB8:1:2::9'), '2001:db8:1:2::/64');
  assert.equal(clientKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.notEqual(clientKey('2001:db8:1:3::1'), clientKey('2001:db8:1:2::1'));
  assert.equal(clientKey(null), 'unknown');
});
