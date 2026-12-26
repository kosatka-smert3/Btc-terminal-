// backtest.test.mjs (run: node --test backtest.test.mjs). Offline; fixture is generated here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBacktest, replay, configHash, VOTING } from './backtest.mjs';
import { buildInputs } from './fetcher.mjs';
import { scoreSignal, computeVerdict } from './engine.js';

globalThis.fetch = async () => { throw new Error('offline test: network call attempted'); };

const DAY = 864e5, N = 1500, START = Date.parse('2022-01-01T00:00:00Z');
const ymd = i => new Date(START + i * DAY).toISOString().slice(0, 10);
const make = fn => Array.from({ length: N }, (_, i) => ({ d: ymd(i), t: START + (i + 1) * DAY, v: fn(i) }));
const GAP = [1450, 1460]; // open interest missing for these days

const series = {
  btc_close: make(i => 20000 + 10 * i + 6000 * Math.sin(i / 90) + 300 * Math.sin(i / 3)),
  mvrv: make(i => 1.6 + Math.sin(i / 100)),
  revenue: make(i => 3e7 * (1 + 0.4 * Math.sin(i / 70))),
  stablecoins: make(i => 1e11 * (1 + i / 3000 + 0.05 * Math.sin(i / 40))),
  dgs2: make(i => 4 + Math.sin(i / 60)),
  funding: make(i => 0.01 + 0.03 * Math.sin(i / 23)),
  fng: make(i => Math.round(50 + 45 * Math.sin(i / 17))),
  oi: make(() => 0).map((r, i) => ({ ...r, venues: { A: 5e9 * (1 + 0.1 * Math.sin(i / 2)) } }))
    .filter((_, i) => i < GAP[0] || i >= GAP[1]),
};
const fixture = { now: new Date(START + (N + 1) * DAY).toISOString(), series };

// A Wednesday, so daily and business-day series are both published up to D-1.
let W = 1470;
while (new Date(START + W * DAY).getUTCDay() !== 3) W++;

let shared;
const full = () => shared ??= (async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bt-'));
  const path = join(dir, 'fixture.json');
  await writeFile(path, JSON.stringify(fixture));
  const out = await runBacktest({ fixture: path, dir });
  const md = await readFile(join(dir, 'fixture-out', 'backtest-report.md'), 'utf8');
  return { ...out, md, path, dir };
})();
const scoresOn = (days, i) => days.find(x => x.d === ymd(i)).scores;

test('V-08 / B-01: a fixture day matches the live scoring path', async () => {
  const nowIso = new Date(START + (W + 1) * DAY).toISOString();
  const raw = {}, meta = {};
  for (const id of ['btc_close', 'mvrv', 'revenue', 'stablecoins', 'dgs2', 'funding', 'fng']) {
    raw[id] = series[id].slice(0, id === 'funding' ? W + 1 : W);
    meta[id] = { status: 'ok', as_of: new Date(raw[id].at(-1).t).toISOString() };
  }
  const inputs = buildInputs({ series: meta, raw }, nowIso);
  const back = scoresOn(replay({ series }).days, W);
  for (const id of ['mvrv', 'mayer', 'regime', 'puell', 'stablecoins', 'dgs2', 'funding', 'fng']) {
    const live = scoreSignal(id, inputs[id]);
    assert.equal(live.status, 'ok', `${id}: ${live.reason}`);
    assert.equal(back[id].score, live.score, id);
  }
  // runBacktest itself must accept the expected verdict and reject a wrong one.
  const v = computeVerdict({ scores: back, snapshot: true });
  const expect = { d: ymd(W), label: v.label, composite: v.composite };
  await runBacktest({ fixture: { ...fixture, expect }, dryRun: true });
  await assert.rejects(runBacktest({ fixture: { ...fixture, expect: { ...expect, composite: 9 } }, dryRun: true }),
    /fixture mismatch/);
});

test('B-02: publication lag, execution lag, no look-ahead', async () => {
  const base = replay({ series }).days;
  const changed = { ...series, mvrv: series.mvrv.map((r, i) => i === W ? { ...r, v: 9 } : r) };
  const after = replay({ series: changed }).days;
  assert.deepEqual(after.slice(0, W + 1), base.slice(0, W + 1)); // not visible on day W
  assert.equal(scoresOn(after, W + 1).mvrv.score, -2); // visible the next day

  const { report } = await full();
  const b = report.strategies.all.buyAndHold.gross;
  const expected = Math.log(series.btc_close[N - 1].v / series.btc_close[N - b.days + 1].v);
  assert.ok(Math.abs(b.logReturn - expected) < 1e-3, 'entry must be the close of D+1');
});

test('B-03: config hash is fixed and printed', async () => {
  const { report, md, validation } = await full();
  assert.match(report.configHash, /^[0-9a-f]{16}$/);
  assert.equal(report.configHash, configHash());
  assert.equal(validation.config_hash, report.configHash);
  assert.ok(md.includes(report.configHash));
});

test('B-04: intervals and effective sample size', async () => {
  const { report } = await full();
  for (const h of [7, 14, 28]) {
    const r = report.composite.all[h];
    for (const key of ['ci', 'hitCi', 'returnCi']) assert.equal(r[key]?.length, 2, `${key} at ${h}d`);
    assert.ok(r.nEffective > 0 && r.nEffective <= r.n);
  }
  assert.equal(report.strategies.all.strategy.net.annualCi.length, 2);
});

test('B-05 / B-06: three baselines, with and without costs', async () => {
  const { report, md } = await full();
  const s = report.strategies.all;
  for (const k of ['strategy', 'buyAndHold', 'sma200']) {
    assert.ok(s[k].gross && s[k].net, k);
    assert.ok(s[k].net.logReturn <= s[k].gross.logReturn, k);
  }
  assert.ok(s.random.pValue > 0 && s.random.pValue <= 1);
  assert.ok(md.includes('10 bp per side') && md.includes('p-value'));
});

test('B-07 / B-08: input timeline, cycles statement and badge', async () => {
  const { report, md } = await full();
  assert.ok(md.includes('## Inputs'));
  assert.equal(report.inputs.find(r => r[0] === 'btc_close')[2], ymd(0));
  assert.ok(md.includes('About 3 cycles'));
  assert.equal(report.badge, 'Unvalidated'); // no forward log
});

test('B-09: manual and pasted inputs never enter the backtest', async () => {
  const { report, md } = await full();
  const manual = { ...fixture, series: { ...series, etf_flows: make(() => 1e9), netflow: make(() => -1e4) } };
  const other = await runBacktest({ fixture: manual, dryRun: true });
  assert.deepEqual(other.report.signals, report.signals);
  assert.deepEqual(Object.keys(report.signals), VOTING);
  assert.ok(md.includes('context only, Unvalidated'));
});

test('B-11: no verdict bands outside engine.js', async () => {
  for (const file of ['backtest.mjs', 'fetcher.mjs', 'sources.mjs']) {
    const code = await readFile(new URL(`./${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /(>=?|<=?)\s*-?0?\.(45|15)\b/, file);
    assert.doesNotMatch(code, /Strong (bullish|bearish)/, file);
  }
});

test('D-04: missing open interest is unread and the dates are listed', async () => {
  const day = scoresOn(replay({ series }).days, GAP[0]);
  assert.equal(day.oi_price.status, 'unread');
  assert.equal(day.oi_price.score, null);
  const { report, md } = await full();
  for (let i = GAP[0]; i <= GAP[1]; i++) assert.ok(report.oiUnread.includes(ymd(i)), ymd(i));
  assert.ok(md.includes('## Open interest unread dates'));
});

test('V-04: every signal reports a score histogram', async () => {
  const { report, md } = await full();
  for (const [id, s] of Object.entries(report.signals)) assert.equal(s.histogram.length, 5, id);
  assert.ok(report.signals.mvrv.histogram.reduce((a, b) => a + b, 0) > 0);
  assert.ok(md.includes('| -2 | -1 | 0 | +1 | +2 |'));
});
