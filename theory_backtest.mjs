// In-sample check of the theory weights. Never touches validation.json or any validated artifact.
import { createHash } from 'node:crypto';
import { writeFile, mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PARAMS, loadData, replay, evaluate } from './backtest.mjs';
import { WEIGHTS } from './screens.mjs';

const DISCLAIMER = 'In-sample, theoretical weights. Not out-of-sample. Not a proven edge. Does not change validated gates.';
const readable = s => Number.isFinite(s?.score) && !['unread', 'context', 'stale'].includes(s.status);
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;

// Same rule as screens.mjs: re-normalise over read weight, need at least half of it.
export function composite(scores) {
  let sum = 0, weight = 0;
  for (const [id, w] of Object.entries(WEIGHTS)) {
    if (!readable(scores[id])) continue;
    sum += w * scores[id].score / 2;
    weight += w;
  }
  return weight >= .5 - 1e-9 ? Math.round(sum / weight * 1e6) / 1e6 : null;
}

export function report({ series, notes = [] }, now = Date.now()) {
  const { days, priceOn } = replay({ series });
  const obs = days.map(x => ({ d: x.d, s: composite(x.scores) }));
  const horizons = Object.fromEntries(PARAMS.horizons.map(h => {
    const r = evaluate(obs, priceOn, h);
    return [`${h}d`, {
      ic: r.ic, ciLow: r.ci?.[0] ?? null, ciHigh: r.ci?.[1] ?? null, hitRate: r.hitRate,
      baseRate: r.baseRate, effN: r.nEffective, n: r.n, subperiods: r.subPeriods,
    }];
  }));
  const signals = Object.keys(WEIGHTS).map(id => {
    const list = days.filter(x => readable(x.scores[id])).map(x => ({ d: x.d, s: x.scores[id].score }));
    return { id, readDays: list.length, meanScore: avg(list.map(x => x.s)), ic28d: list.length ? evaluate(list, priceOn, 28).ic : null };
  });
  const unread = signals.filter(s => !s.readDays).map(s => s.id);
  const scored = obs.filter(o => o.s != null);
  return {
    generated_at: new Date(now).toISOString(),
    config_hash: createHash('sha256').update(JSON.stringify({ weights: WEIGHTS, horizons: PARAMS.horizons, tuned: false })).digest('hex'),
    disclaimer: DISCLAIMER,
    scored: { days: scored.length, first: scored[0]?.d ?? null, last: scored.at(-1)?.d ?? null },
    horizons,
    signal_diagnostics: signals,
    input_timeline: Object.entries(series).map(([id, rows]) => ({ id, first: rows[0]?.d ?? null, last: rows.at(-1)?.d ?? null, rows: rows.length })),
    notes: [...notes,
      `Unread on every date: ${unread.join(', ') || 'none'}`,
      'The set of read signals changes over time; see input_timeline.',
      'Hit rate uses the sign of the composite, including values inside the Neutral band.',
      'Historical data is the latest revision, not what was first published.'],
  };
}

async function main() {
  const data = await loadData(process.env, Date.now());
  if (!data.series.btc_close) throw new Error(`no btc_close history. ${data.notes.join('; ')}`);
  const out = report(data);
  console.log(JSON.stringify({ scored: out.scored, horizons: out.horizons, notes: out.notes }, null, 2));
  if (!out.scored.days) throw new Error('no day had enough read weight; nothing written');
  if (process.argv.includes('--dry-run')) return;
  await mkdir('data', { recursive: true });
  await writeFile('data/theory_validation.json', JSON.stringify(out, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error(`theory backtest failed: ${e.message}`); process.exitCode = 1; });
}
