// engine.js — v3.2 scoring engine (Node 20 ESM, no dependencies)
//
// scoreSignal input: { asOf, now, manual?, ...data }. Arrays are oldest first and end at the scored period.
// asOf is one ISO string, or an object keyed by series id (e.g. { vix, vix3m }).
//   mvrv {value, history}          mayer, regime {closes}       puell {revenue}  (issuance + fees, USD/day)
//   netliq {weeks:[{walcl, wdtgal, rrp}]}  (millions, millions, billions; same Wednesday)
//   stablecoins, dgs2, dfii10, dxy, hy_oas {series}             vix {vix, vix3m}
//   equity_trend {sp500, nasdaq}   funding {value, history}     fng {value}
//   oi_price {price, price24hAgo, oi, oi24hAgo, funding}        basis {future, index, days}
// Funding is in percent per 8 h (0.05 = +0.05%). Yields and OAS are in percent.

const DAY = 864e5, HOUR = 36e5;
const s = (min, max, staleH, lag, open = false) => ({ min, max, stale: staleH * HOUR, lag, open });
const positive = (staleH, lag) => s(0, Infinity, staleH, lag, true);
const numeric = (staleH, lag) => s(-Infinity, Infinity, staleH, lag);

export const CONFIG = {
  series: {
    netliq: s(3e6, 9e6, 240, 'friday'),
    dgs2: s(-1, 12, 120, 'bday'),
    dfii10: s(-3, 12, 120, 'bday'),
    hy_oas: s(1, 25, 120, 'bday'),
    vix: s(5, 100, 120, 'day'),
    vix3m: s(5, 100, 120, 'day'),
    eurusd: s(0.5, 2, 120, 'day'),
    usdjpy: s(70, 250, 120, 'day'),
    gbpusd: s(0.8, 2.5, 120, 'day'),
    dxy: positive(120, 'day'),
    sp500: positive(120, 'day'),
    nasdaq: positive(120, 'day'),
    move: positive(120, 'day'),
    dtwexbgs: positive(336, 'monday'),
    btc: s(1000, 1e6, 36, 'none'),
    btc_close: { ...s(1000, 1e6, 36, 'day'), staleFromUsable: true },
    mvrv: s(0.2, 10, 72, 'day'),
    hashrate: positive(72, 'day'),
    revenue: positive(72, 'day'),
    stablecoins: positive(72, 'day'),
    fng: s(0, 100, 72, 'day'),
    funding: s(-1, 1, 24, 'none'),
    oi: numeric(24, 'none'),
    basis: numeric(24, 'none'),
    etf_flows: numeric(72, 'bday'),
    netflow: numeric(168, 'none'),
  },
  layers: {
    A: { valuation: ['mvrv', 'mayer', 'puell'], trend: ['regime'] },
    B: { liquidity: ['netliq', 'stablecoins'], rates_usd: ['dgs2', 'dfii10', 'dxy'], risk: ['hy_oas', 'vix', 'equity_trend'] },
    C: { leverage: ['funding', 'oi_price', 'basis'], sentiment: ['fng'] },
  },
  weights: { valuation: 1, trend: 1, liquidity: 1, rates_usd: 1, risk: 1, leverage: 1, sentiment: 0.5 },
  context: ['hash_ribbon', 'liquidations', 'long_short', 'dvol', 'skew', 'etf_flows', 'netflow'],
  mvrvAnchors: { bullBelow: 1, capAt: 2.5, floorAbove: 3.5 },
  thresholds: {
    percentile: [10, 25, 75, 90],
    puell: [0.5, 0.8, 2.2, 3.5],
    netliqZ: [0.4, 1], fundingZ: [1, 2],
    fundingCap: 0.05, fundingFloor: -0.03,
    stableUp: 0.02, stableDown: -0.01,
    yieldMove: 0.25, dxyMove: 0.02, oasMove: 0.5,
    vixHigh: 25, vixLow: 15, ratioHigh: 1, ratioLow: 0.9,
    oiPriceMove: 0.01, oiMove: 0.02, oiFunding: 0.03,
    basisHigh: 0.15, basisLow: 0.03,
    fngLow: 20, fngHigh: 75,
    strong: 0.45, plain: 0.15, hysteresis: 0.05,
    layerCoverage: 0.6, strongCoverage: 0.8, strongLayers: 2,
  },
  windows: { sma: 200, weekSmaDays: 1400, slope: 20, change: 20, stable: 30, puell: 365, sdDays: 365,
             netliqChange: 13, netliqZ: 156, fundingZ: 90, percentileMin: 2 },
  lags: { bday: 'plus 1 business day', friday: 'Friday of that week', monday: 'following Monday',
          day: 'plus 1 day', none: 'at observation' },
  placeholder: ['weights', 'thresholds', 'mvrvAnchors', 'all voting rules'],
  provisional: true,
};

const T = CONFIG.thresholds, W = CONFIG.windows;

function usableAt(lag, t) {
  if (lag === 'none') return t;
  if (lag === 'day') return t + DAY;
  const dow = new Date(t).getUTCDay();
  const midnight = Math.floor(t / DAY) * DAY;
  if (lag === 'friday') return midnight + ((5 - dow + 7) % 7) * DAY;
  if (lag === 'monday') return midnight + (((8 - dow) % 7) || 7) * DAY;
  let u = t; // business day: weekends skipped, holidays not modelled
  do u += DAY; while ([0, 6].includes(new Date(u).getUTCDay()));
  return u;
}

export function validateValue(seriesId, value, asOfIso, nowIso) {
  const bad = reason => ({ ok: false, unread: true, reason });
  const c = Object.hasOwn(CONFIG.series, seriesId) ? CONFIG.series[seriesId] : null;
  if (!c) return bad(`unknown series ${seriesId}`);
  if (!Number.isFinite(value)) return bad(`${seriesId}: missing or non-numeric value`);
  const asOf = Date.parse(asOfIso), now = Date.parse(nowIso);
  if (!Number.isFinite(asOf) || !Number.isFinite(now)) return bad(`${seriesId}: missing or invalid as_of/now`);
  if (value < c.min || value > c.max || (c.open && value <= c.min))
    return bad(`${seriesId}: ${value} out of range`);
  const usable = usableAt(c.lag, asOf);
  if (now < usable) return bad(`${seriesId}: not yet published`);
  if (now - (c.staleFromUsable ? usable : asOf) > c.stale)
    return bad(`${seriesId}: stale, last as of ${asOfIso}`);
  return { ok: true, unread: false, reason: null };
}

// ---------- helpers ----------
const clean = x => Math.sign(x) * Math.round(Math.abs(x) * 1e10) / 1e10;
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
const zLast = a => { const d = sd(a); return d > 0 ? clean((a.at(-1) - mean(a)) / d) : 0; };
const sma = (a, n, end = a.length) => mean(a.slice(end - n, end));

class Unread extends Error {}
const need = (cond, reason) => { if (!cond) throw new Unread(reason); };
const arr = (a, n, name) => {
  need(Array.isArray(a) && a.length >= n, `${name}: needs ${n} observations`);
  need(a.slice(-n).every(Number.isFinite), `${name}: gaps in history`);
  return a;
};
const check = (i, series, value, key = series) => {
  const asOf = typeof i.asOf === 'object' ? i.asOf?.[key] : i.asOf;
  const r = validateValue(series, value, asOf, i.now);
  need(r.ok, r.reason);
  return value;
};

function percentileScore(v, history) {
  arr(history, Math.max(W.percentileMin, history?.length ?? 0), 'percentile history');
  const below = history.filter(x => x < v).length, equal = history.filter(x => x === v).length;
  const p = 100 * (below + equal / 2) / history.length;
  const [a, b, c, d] = T.percentile;
  return p <= a ? 2 : p <= b ? 1 : p >= d ? -2 : p >= c ? -1 : 0;
}

function change(i, series, { pct = false, n = W.change } = {}) {
  const a = arr(i.series, n + 1, series);
  const now = check(i, series, a.at(-1)), then = a.at(-1 - n);
  return clean(pct ? now / then - 1 : now - then);
}

const moveScore = (d, size) => d >= size ? -1 : d <= -size ? 1 : 0;

const RULES = {
  mvrv(i) {
    const v = check(i, 'mvrv', i.value), a = CONFIG.mvrvAnchors;
    let score = percentileScore(v, i.history);
    if (v < a.bullBelow) score = 2;
    if (v >= a.capAt) score = Math.min(score, -1);
    if (v > a.floorAbove) score = -2;
    return score;
  },
  mayer(i) {
    const c = arr(i.closes, W.sma + 1, 'closes');
    arr(c, c.length, 'closes');
    check(i, 'btc_close', c.at(-1));
    const h = [];
    for (let e = W.sma; e <= c.length; e++) h.push(c[e - 1] / sma(c, W.sma, e));
    return percentileScore(h.at(-1), h);
  },
  puell(i) {
    const r = arr(i.revenue, W.puell, 'revenue');
    const v = clean(check(i, 'revenue', r.at(-1)) / sma(r, W.puell));
    const [a, b, c, d] = T.puell;
    return v < a ? 2 : v < b ? 1 : v > d ? -2 : v > c ? -1 : 0;
  },
  regime(i) {
    const c = arr(i.closes, W.weekSmaDays + W.slope, 'closes');
    const price = check(i, 'btc_close', c.at(-1)), n = c.length;
    const d200 = sma(c, W.sma), w200 = sma(c, W.weekSmaDays);
    const d0 = sma(c, W.sma, n - W.slope), w0 = sma(c, W.weekSmaDays, n - W.slope);
    let base = 0;
    if (price > d200 && price > w200 && d200 > d0 && w200 > w0) base = 1;
    if (price < d200 && price < w200 && d200 < d0 && w200 < w0) base = -1;
    if (!base) return 0;
    const ds = [];
    for (let e = n - W.sdDays + 1; e <= n; e++) ds.push(c[e - 1] / sma(c, W.sma, e) - 1);
    return Math.abs(ds.at(-1)) > sd(ds) ? base * 2 : base;
  },
  netliq(i) {
    need(!i.manual, 'netliq: manual entry is not supported');
    const n = W.netliqChange + W.netliqZ;
    need(Array.isArray(i.weeks) && i.weeks.length >= n, `netliq: needs ${n} weeks`);
    const level = i.weeks.slice(-n).map(w => {
      need([w?.walcl, w?.wdtgal, w?.rrp].every(Number.isFinite), 'netliq: gaps in history');
      return w.walcl - w.wdtgal - w.rrp * 1000;
    });
    check(i, 'netliq', level.at(-1));
    const z = zLast(level.slice(W.netliqChange).map((v, k) => v - level[k]));
    const [a, b] = T.netliqZ;
    return z >= b ? 2 : z >= a ? 1 : z <= -b ? -2 : z <= -a ? -1 : 0;
  },
  stablecoins(i) {
    const d = change(i, 'stablecoins', { pct: true, n: W.stable });
    return d > T.stableUp ? 1 : d < T.stableDown ? -1 : 0;
  },
  dgs2: i => moveScore(change(i, 'dgs2'), T.yieldMove),
  dfii10: i => moveScore(change(i, 'dfii10'), T.yieldMove),
  dxy: i => moveScore(change(i, 'dxy', { pct: true }), T.dxyMove),
  hy_oas: i => moveScore(change(i, 'hy_oas'), T.oasMove),
  vix(i) {
    const v = check(i, 'vix', i.vix), ratio = v / check(i, 'vix3m', i.vix3m);
    if (v > T.vixHigh || ratio > T.ratioHigh) return -1;
    return v < T.vixLow && ratio < T.ratioLow ? 1 : 0;
  },
  equity_trend(i) {
    const side = id => {
      const a = arr(i[id], W.sma, id);
      return Math.sign(clean(check(i, id, a.at(-1)) - sma(a, W.sma)));
    };
    const x = side('sp500'), y = side('nasdaq');
    return x === y ? x : 0;
  },
  funding(i) {
    const v = check(i, 'funding', i.value);
    const z = zLast([...arr(i.history, W.fundingZ, 'funding history').slice(-W.fundingZ, -1), v]);
    const [a, b] = T.fundingZ;
    let score = z >= b ? -2 : z >= a ? -1 : z <= -b ? 2 : z <= -a ? 1 : 0;
    if (v >= T.fundingCap) score = Math.min(score, -1);
    if (v <= T.fundingFloor) score = Math.max(score, 1);
    return score;
  },
  oi_price(i) {
    const p = check(i, 'btc', i.price, 'price'), oi = check(i, 'oi', i.oi);
    const f = check(i, 'funding', i.funding);
    need(i.price24hAgo > 0 && i.oi24hAgo > 0, 'oi_price: missing 24 h history');
    const dp = clean(p / i.price24hAgo - 1), doi = clean(oi / i.oi24hAgo - 1);
    if (Math.abs(dp) < T.oiPriceMove || Math.abs(doi) < T.oiMove) return 0;
    if (dp > 0) return doi > 0 && f >= T.oiFunding ? -1 : 0;
    return doi < 0 || f < 0 ? 1 : 0;
  },
  basis(i) {
    need(i.future > 0 && i.index > 0, 'basis: missing future or index');
    need(Number.isFinite(i.days) && i.days >= 30, 'basis: needs a quarterly with 30+ days left');
    const v = clean(check(i, 'basis', (i.future / i.index - 1) * 365 / i.days));
    return v > T.basisHigh ? -1 : v < T.basisLow ? 1 : 0;
  },
  fng(i) {
    const v = check(i, 'fng', i.value);
    return v <= T.fngLow ? 1 : v >= T.fngHigh ? -1 : 0;
  },
};

function hashRibbon(i) {
  try {
    const h = arr(i.hashrate, 90, 'hashrate');
    check(i, 'hashrate', h.at(-1));
    const above = k => sma(h, 30, h.length - k) >= sma(h, 60, h.length - k);
    if (!above(0)) return 'capitulation';
    for (let k = 0; k < 30; k++) if (!above(k + 1)) return 'recovery cross within 30 days';
    return 'no signal';
  } catch (e) {
    if (e instanceof Unread) return e.message;
    throw e;
  }
}

export function scoreSignal(id, input) {
  const i = input ?? {}, manual = i.manual === true;
  const out = (score, status, reason = null) => ({ score, status, reason, manual });
  if (CONFIG.context.includes(id))
    return out(null, 'context', id === 'hash_ribbon' ? hashRibbon(i) : null);
  if (!Object.hasOwn(RULES, id)) return out(null, 'unread', `unknown signal ${id}`);
  try {
    return out(RULES[id](i), 'ok');
  } catch (e) {
    return out(null, 'unread', e instanceof Unread ? e.message : `${id}: bad input`);
  }
}

// ---------- verdict ----------
const PCT = { 2: 'its percentile rises above 10', 1: 'its percentile leaves the 10–25 band',
  '-1': 'its percentile leaves the 75–90 band', '-2': 'its percentile falls below 90' };
const sides = (up, down) => ({ 1: up, '-1': down });
const FLIP = {
  mvrv: { 2: 'MVRV is 1 or more and its percentile is above 10',
    1: 'its percentile leaves the 10–25 band, or MVRV crosses 1 or 2.5',
    '-1': 'MVRV is below 2.5 with percentile below 75, or percentile reaches 90, or MVRV exceeds 3.5',
    '-2': 'MVRV is 3.5 or less and its percentile is below 90' },
  mayer: PCT,
  puell: { 2: 'Puell reaches 0.5', 1: 'Puell leaves 0.5 to 0.8', '-1': 'Puell leaves 2.2 to 3.5', '-2': 'Puell falls to 3.5 or less' },
  regime: { 2: 'distance from the 200-day SMA falls within 1 standard deviation, or the trend base breaks',
    1: 'the trend base breaks, or distance exceeds 1 standard deviation',
    '-1': 'the trend base breaks, or distance exceeds 1 standard deviation',
    '-2': 'distance from the 200-day SMA falls within 1 standard deviation, or the trend base breaks' },
  netliq: { 2: 'the z-score falls below 1', 1: 'the z-score leaves 0.4 to 1', '-1': 'the z-score leaves -1 to -0.4', '-2': 'the z-score rises above -1' },
  stablecoins: sides('30-day supply change falls to +2% or less', '30-day supply change recovers to -1% or more'),
  dgs2: sides('the 20-observation change rises above -25 bp', 'the 20-observation change falls below +25 bp'),
  dfii10: sides('the 20-observation change rises above -25 bp', 'the 20-observation change falls below +25 bp'),
  dxy: sides('the 20-observation change rises above -2%', 'the 20-observation change falls below +2%'),
  hy_oas: sides('the 20-observation change rises above -50 bp', 'the 20-observation change falls below +50 bp'),
  vix: sides('VIX reaches 15 or VIX/VIX3M reaches 0.9', 'VIX is 25 or less and VIX/VIX3M is 1 or less'),
  equity_trend: sides('either index closes at or below its 200-day SMA', 'either index closes at or above its 200-day SMA'),
  funding: { 2: 'the z-score rises above -2', 1: 'the z-score leaves -2 to -1 and funding is above -0.03%',
    '-1': 'the z-score leaves 1 to 2 and funding is below +0.05%', '-2': 'the z-score falls below 2' },
  oi_price: sides('the 24 h price, open interest or funding condition stops holding (1%, 2%, 0)',
    'the 24 h price, open interest or funding condition stops holding (1%, 2%, +0.03%)'),
  basis: sides('annualised basis reaches 3%', 'annualised basis falls to 15% or less'),
  fng: sides('Fear and Greed rises above 20', 'Fear and Greed falls below 75'),
};

const NONE = 'No read';
const isStrong = l => l?.startsWith('Strong ') ?? false;
const dirOf = l => l?.includes('ullish') ? 1 : l?.includes('earish') ? -1 : 0;
const plainOf = l => dirOf(l) > 0 ? 'Bullish bias' : 'Bearish bias';
const labelFor = c => c >= T.strong ? 'Strong bullish bias' : c >= T.plain ? 'Bullish bias'
  : c > -T.plain ? 'Neutral' : c > -T.strong ? 'Bearish bias' : 'Strong bearish bias';

function outsideBand(c, label) {
  const { plain: p, strong: q, hysteresis: h } = T;
  const [lo, hi] = {
    'Strong bullish bias': [q, Infinity], 'Bullish bias': [p, q], Neutral: [-p, p],
    'Bearish bias': [-q, -p], 'Strong bearish bias': [-Infinity, -q],
  }[label];
  return c >= clean(hi + h) || c <= clean(lo - h);
}

export function computeVerdict({ scores = {}, prevLabel = null, prevOutsideCount = 0, snapshot = false }) {
  const layers = {}, unread = [], votes = [];
  let readW = 0, totalW = 0;

  for (const [layer, clusters] of Object.entries(CONFIG.layers)) {
    const out = {};
    let layerRead = 0, layerTotal = 0, sum = 0;
    for (const [name, ids] of Object.entries(clusters)) {
      const weight = CONFIG.weights[name];
      const read = ids.filter(id => {
        const x = scores[id];
        const ok = x && !['unread', 'context'].includes(x.status) && [-2, -1, 0, 1, 2].includes(x.score);
        if (!ok) unread.push({ id, reason: x?.reason ?? (x ? 'unread' : 'not provided') });
        return ok;
      });
      const score = read.length ? mean(read.map(id => scores[id].score)) : null;
      out[name] = { score, weight, status: read.length ? 'ok' : 'unread' };
      layerTotal += weight;
      if (read.length) {
        layerRead += weight;
        sum += weight * score;
        for (const id of read) votes.push({ id, layer, score: scores[id].score, w: weight / read.length });
      }
    }
    const coverage = layerRead / layerTotal, ok = coverage >= T.layerCoverage;
    layers[layer] = { score: ok ? clean(sum / layerRead) : null, coverage,
      status: ok ? 'ok' : 'unread', clusters: out, readWeight: layerRead };
    readW += layerRead;
    totalW += layerTotal;
  }

  const live = Object.values(layers).filter(l => l.score !== null);
  const composite = live.length >= 2 ? clean(mean(live.map(l => l.score)) / 2) : null;
  const coverage = readW / totalW;
  const same = sign => live.filter(l => Math.sign(l.score) === sign).length;
  const strongOk = sign => coverage >= T.strongCoverage && same(sign) >= T.strongLayers;

  let candidate = composite === null ? NONE : labelFor(composite);
  if (isStrong(candidate) && !strongOk(Math.sign(composite))) candidate = plainOf(candidate);

  let label = prevLabel ?? NONE, pendingLabel = null, outsideCount = prevOutsideCount;
  if (!snapshot) {
    if (candidate !== label && outsideCount > 0) pendingLabel = candidate;
  } else if (candidate === NONE || !prevLabel || prevLabel === NONE) {
    label = candidate;
    outsideCount = 0;
  } else {
    if (isStrong(label) && !strongOk(dirOf(label))) label = plainOf(label);
    if (candidate !== label && outsideBand(composite, label)) {
      outsideCount = prevOutsideCount + 1;
      if (outsideCount >= 2) { label = candidate; outsideCount = 0; }
      else pendingLabel = candidate;
    } else outsideCount = 0;
  }

  const agreement = composite === null ? 0 : same(Math.sign(composite)) / live.length;
  const value = coverage * agreement;
  const confidence = { value, level: value < 0.5 ? 'Low' : value < 0.8 ? 'Medium' : 'High' };

  const dir = label === NONE ? 0 : dirOf(label);
  let invalidation = 'No bias to invalidate';
  if (dir) {
    const top = votes
      .filter(v => layers[v.layer].score !== null && v.score * dir > 0)
      .map(v => ({ ...v, c: v.score * dir * v.w / layers[v.layer].readWeight }))
      .sort((a, b) => b.c - a.c)[0];
    invalidation = top
      ? `${top.id}: score ${top.score > 0 ? '+' : ''}${top.score} changes if ${FLIP[top.id][top.score]}`
      : 'No current signal supports the held label';
  }

  for (const l of Object.values(layers)) delete l.readWeight;
  return {
    layers, composite, label, pendingLabel, outsideCount, coverage, agreement, confidence,
    invalidation, badge: 'Unvalidated',
    manualInputs: Object.keys(scores).filter(id => scores[id]?.manual),
    unread,
  };
}
