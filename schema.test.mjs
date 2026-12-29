// schema.test.mjs: offline shape tests for latest.json and source_health.csv. node --test schema.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachScreens } from './screens.mjs';
import { buildInputs, run, sourceHealth, HEALTH_HEAD } from './fetcher.mjs';

const DAY = 864e5;
const NOW = Date.parse('2026-12-29T08:00:00Z'); // Tuesday, inside the London window
const iso = t => new Date(t).toISOString();
const day = t => iso(t).slice(0, 10);
const px = i => 48000 + 2500 * Math.sin(i / 9) + 300 * Math.sin(i);

function fixtureData() {
  const today = Date.parse(day(NOW));
  const daily = Array.from({ length: 1500 }, (_, k) => {
    const t = today - (1500 - k) * DAY;
    return { d: day(t), t: t + DAY, v: px(k - 1500) };
  });
  const ohlc = daily.slice(-90).map(r => ({ d: r.d, o: r.v - 100, h: r.v + 800, l: r.v - 700, c: r.v }));
  const ticks = Array.from({ length: 200 }, (_, k) => {
    const t = NOW - (199 - k) * 9e5;
    return { d: day(t), t, v: px(0) + 200 * Math.sin(k / 15) };
  });
  const meta = source => ({ status: 'ok', source, as_of: iso(NOW), derivedOnly: false });
  const data = {
    series: { btc_close: meta('Coin Metrics'), btc: meta('Binance'), btc_ohlcv: meta('Coinbase Exchange') },
    history: { btc_close: daily.slice(-400).map(({ d, v }) => ({ d, v })) },
    screensRaw: { crypto: {}, bonds: {}, fx: {}, stocks: {} },
    quality: {
      'Coin Metrics': { last_success: iso(NOW), errors_24h: 0, fallback: 'none', notes: [] },
      'Yahoo Finance': { last_success: null, errors_24h: 2, fallback: 'none', notes: ['Yahoo Finance: HTTP 429'] },
    },
    crosscheck_log: [],
  };
  Object.defineProperty(data, 'raw', { value: { btc_close: daily, btc: ticks, btc_ohlcv: ohlc } });
  return data;
}

function fixtureLatest(data) {
  const verdict = { label: 'No read', composite: null, coverage: 0, badge: 'Unvalidated' };
  return {
    schema_version: 4, generated_at: iso(NOW), series: data.series, history: data.history, signals: {}, layers: {},
    verdict, verdict_daily: verdict, verdict_weekly: verdict, verdict_14d: verdict, screens: {},
    quality: data.quality, composite_history: [], forward_log: { days: 4 },
    quality_7d: sourceHealth([HEALTH_HEAD.join(',')], data.quality, NOW, false).summary,
  };
}

const REQUIRED = ['schema_version', 'generated_at', 'series', 'history', 'signals', 'layers', 'verdict', 'verdict_daily',
  'verdict_weekly', 'verdict_14d', 'screens', 'quality', 'composite_history', 'forward_log', 'theory', 'dayPlan', 'alerts', 'brief'];

function built() {
  const data = fixtureData();
  data.theoryScores = {
    regime: { score: 1, status: 'ok' },
    hy_oas: { score: null, status: 'unread', reason: 'hy_oas: stale, last as of 2026-12-01' },
    netliq: { score: null, status: 'unread', reason: 'walcl: stale, last as of 2026-12-01' },
  };
  const latest = fixtureLatest(data);
  attachScreens(latest, data, NOW);
  return latest;
}

test('latest has every required key', () => {
  const latest = built();
  for (const key of REQUIRED) assert.ok(key in latest, key);
});

test('theory shape', () => {
  const t = built().theory;
  for (const key of ['label', 'composite', 'readWeight']) assert.ok(key in t, key);
  for (const key of ['contributions', 'missing']) assert.ok(Array.isArray(t[key]), key);
  assert.ok(Array.isArray(t.sensitivity?.scenarios), 'sensitivity.scenarios');
  assert.equal(typeof t.disclaimer, 'string');
  assert.equal(typeof t.tag, 'string');
});

test('missing reasons read "id: reason"', () => {
  const text = built().theory.missing.map(m => m.text);
  assert.ok(text.some(x => x.startsWith('hy_oas: stale')), text.join(' | '));
  assert.ok(text.some(x => x.startsWith('netliq: walcl stale')), text.join(' | '));
});

test('day plan has both sides and their status', () => {
  const p = built().dayPlan;
  for (const key of ['direction', 'state', 'grade', 'sessions']) assert.ok(key in p, key);
  assert.ok(Array.isArray(p.checklist) && p.checklist.length > 0);
  for (const side of ['short', 'long']) {
    for (const key of ['entryLow', 'entryHigh', 'sl', 'invalidation', 'tp1', 'tp2', 'tp3', 'rr1', 'rr2', 'rr3',
      'available', 'reasonIfUnavailable', 'mid', 'zoneWidth', 'statusNow']) assert.ok(key in p[side], `${side}.${key}`);
    assert.ok(['waiting', 'in_zone', 'beyond_sl', 'unavailable'].includes(p.sideStatus[side].status));
  }
});

test('alerts, brief and source issues', () => {
  const latest = built();
  assert.ok(['info', 'warn', 'danger'].includes(latest.alerts.level));
  assert.ok(latest.alerts.items.some(i => i.id === 'source_down' && i.source === 'Yahoo Finance'));
  assert.equal(typeof latest.brief.text, 'string');
  assert.ok(!JSON.stringify(latest).includes('[object HTML'));
});

test('attachScreens tolerates missing quality_7d', () => {
  const data = fixtureData(), latest = fixtureLatest(data);
  delete latest.quality_7d;
  attachScreens(latest, data, NOW);
  assert.ok(Array.isArray(latest.alerts.items));
});

test('one failed run does not mark a source down after a recent success', () => {
  const head = HEALTH_HEAD.join(',');
  const lines = [head, `2026-12-28,FRED,${iso(NOW - 10 * 36e5)},0,0,none,`];
  const { summary } = sourceHealth(lines, { FRED: { last_success: null, errors_24h: 1 } }, NOW, true);
  assert.equal(summary.FRED.status, 'healthy');
  assert.equal(summary.FRED.days_present_7d, 2);
});

test('buildInputs accepts the fixture', () => {
  const inputs = buildInputs(fixtureData(), iso(NOW));
  assert.ok(inputs && typeof inputs === 'object');
});

test('run(): source_health.csv is upserted once per source per day', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'schema-'));
  try {
    await writeFile(join(dir, 'source_health.csv'), `${HEALTH_HEAD.join(',')}\n2026-09-01,Old,,,1,none,\n2026-12-28,FRED,${iso(NOW - DAY)},0,1,none,x\n`);
    const go = at => run({ env: {}, now: iso(at), dir, fetchAll: async () => fixtureData() });
    await go(NOW);
    const first = await readFile(join(dir, 'source_health.csv'), 'utf8');
    const { latest } = await go(NOW + 9e5);
    const second = await readFile(join(dir, 'source_health.csv'), 'utf8');
    assert.equal(second, first, 'an unchanged 15-minute run must not rewrite the file');
    const rows = second.trim().split('\n');
    assert.equal(rows[0], HEALTH_HEAD.join(','));
    const keys = rows.slice(1).map(r => r.split(',').slice(0, 2).join());
    assert.equal(new Set(keys).size, keys.length, 'no duplicate rows');
    assert.ok(second.includes('2026-12-28,FRED,'), 'earlier day kept');
    assert.ok(!second.includes('2026-09-01'), 'rows older than 60 days pruned');
    for (const key of [...REQUIRED, 'quality_7d']) assert.ok(key in latest, key);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
