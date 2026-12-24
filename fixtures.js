// Input shapes follow the engine.js contract:
// - scores passed to computeVerdict: { id: {score, status, reason, manual} }
// - every scoreSignal input has now and asOf; arrays are numbers, oldest first, ending at the scored period
// - series signals: {series}; netliq: {weeks:[{walcl, wdtgal, rrp}]} (millions, millions, billions)
// - puell: {revenue} (issuance + fees, already summed); hash_ribbon: {hashrate}
// - the caller passes only published periods; engine.js rejects an unpublished last period
// - context ids include hash_ribbon and netflow

export const LAYERS = {
  A: { valuation: ["mvrv", "mayer", "puell"], trend: ["regime"] },
  B: {
    liquidity: ["netliq", "stablecoins"],
    rates_usd: ["dgs2", "dfii10", "dxy"],
    risk: ["hy_oas", "vix", "equity_trend"],
  },
  C: { leverage: ["funding", "oi_price", "basis"], sentiment: ["fng"] },
};

export const VOTING_IDS = Object.values(LAYERS).flatMap((l) => Object.values(l).flat());
export const TOTAL_WEIGHT = 6.5;

export const entry = (score) => ({
  score,
  status: score === null ? "unread" : "ok",
  reason: score === null ? "fixture unread" : "fixture",
  manual: false,
});

export function vector(overrides = {}, fill = 0) {
  return Object.fromEntries(
    VOTING_IDS.map((id) => [id, entry(id in overrides ? overrides[id] : fill)]),
  );
}

export const set = (ids, score) => Object.fromEntries(ids.map((id) => [id, score]));

export const verdictInput = (scores, extra = {}) => ({
  scores,
  prevLabel: null,
  prevOutsideCount: 0,
  snapshot: true,
  ...extra,
});

export const MIRROR_LABEL = {
  "Strong bullish bias": "Strong bearish bias",
  "Bullish bias": "Bearish bias",
  Neutral: "Neutral",
  "Bearish bias": "Bullish bias",
  "Strong bearish bias": "Strong bullish bias",
  "No read": "No read",
};

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomScores(rand) {
  return Object.fromEntries(
    VOTING_IDS.map((id) => [id, rand() < 0.1 ? null : Math.floor(rand() * 5) - 2]),
  );
}

export const LADDER = [
  { name: "all zero", scores: vector(), composite: 0, label: "Neutral" },
  { name: "layer A +2", scores: vector(set(["mvrv", "mayer", "puell", "regime"], 2)), composite: 1 / 3, label: "Bullish bias" },
  { name: "layer A -2", scores: vector(set(["mvrv", "mayer", "puell", "regime"], -2)), composite: -1 / 3, label: "Bearish bias" },
  { name: "all +2", scores: vector({}, 2), composite: 1, label: "Strong bullish bias" },
  { name: "all -2", scores: vector({}, -2), composite: -1, label: "Strong bearish bias" },
];

export const CANCELLATION = { scores: vector({ regime: 1, fng: -1 }), composite: 1 / 36 };

export const HYSTERESIS = {
  // C = 1/3: more than 0.05 above the Neutral band
  beyond: vector(set(["mvrv", "mayer", "puell", "regime"], 2)),
  // C = 1/6: above the 0.15 edge, but inside the 0.05 margin
  withinMargin: vector({ mvrv: 2, mayer: null, puell: null }),
};

export const STRONG = {
  lowCoverage: vector({ netliq: null, stablecoins: null, fng: null }, 2),
  // C = 0.5 with only layer A positive; coverage 5.5/6.5 (sentiment is still a read cluster)
  oneLayerSameSign: vector({
    ...set(["mvrv", "mayer", "puell", "regime"], 2),
    funding: null, oi_price: null, basis: null,
  }),
};

// ---------- dates ----------
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const utc = (d) => Date.parse(`${d}T00:00:00Z`);

function datesEnding(end, n, stepDays = 1) {
  return Array.from({ length: n }, (_, i) => iso(utc(end) - (n - 1 - i) * stepDays * DAY));
}

function weekdaysEnding(end, n) {
  const out = [];
  for (let t = utc(end); out.length < n; t -= DAY) {
    const d = new Date(t).getUTCDay();
    if (d !== 0 && d !== 6) out.unshift(iso(t));
  }
  return out;
}

export const NOW = "2026-12-24T12:00:00Z";

// ---------- D-01 ----------
export const D01 = {
  walcl: 6749679,      // $ millions
  wdtgal: 849676,      // $ millions
  rrpontsyd: 0.296,    // $ billions
  expectedMillions: 5899707,
  expectedDisplay: "$5.90T",
};

// ---------- net liquidity rows (Wednesdays) ----------
function netliqRows(walclStep, rrpStep) {
  const n = 220;
  return datesEnding("2026-12-16", n, 7).map((date, i) => {
    const k = Math.max(0, i - (n - 14)); // 0..13 over the last 13 weeks
    return {
      date,
      walcl: D01.walcl + 2000 * Math.sin(i * 1.7) + (walclStep * k) / 13,
      wdtgal: D01.wdtgal,
      rrpontsyd: 400 + (rrpStep * k) / 13,
    };
  });
}

const netliqInput = (rows, now) => ({
  now,
  asOf: rows.at(-1).date,
  weeks: rows.map((r) => ({ walcl: r.walcl, wdtgal: r.wdtgal, rrp: r.rrpontsyd })),
});

// ---------- D-12 ----------
// Correct units: -100,000 + 300,000 = +200,000 (score +2).
// If RRP is not multiplied by 1000 the sign flips.
export const D12 = {
  rrpFalls: netliqInput(netliqRows(-100000, -300), NOW),
  rrpRises: netliqInput(netliqRows(100000, 300), NOW),
};

// ---------- D-05 ----------
function d05Rows() {
  const rows = netliqRows(0, 0);
  const n = rows.length;
  for (let i = n - 14; i < n - 1; i++) {
    rows[i] = { ...rows[i], walcl: rows[i].walcl - (100000 * (i - (n - 15))) / 13 };
  }
  rows[n - 1] = { ...rows[n - 1], walcl: D01.walcl + 500000 };
  return rows;
}

const D05_ROWS = d05Rows();

export const D05 = {
  asOf: "2026-12-16",
  wednesday: "2026-12-16T23:00:00Z",
  thursday: "2026-12-17T23:00:00Z",
  friday: "2026-12-18T23:00:00Z",
  withLatest: (now) => netliqInput(D05_ROWS, now),
  withoutLatest: (now) => netliqInput(D05_ROWS.slice(0, -1), now),
};

// ---------- D-03 ----------
// 20 observations back = 4.30; 20 calendar days back = 4.00
export const D03 = (() => {
  const dates = weekdaysEnding("2026-12-22", 40);
  const n = dates.length;
  return {
    now: NOW,
    asOf: dates.at(-1),
    series: dates.map((_, i) => (i <= n - 21 ? 4.3 : 4.0)),
  };
})();

// ---------- D-07 ----------
const total = (d) => d.issuanceUsd + d.feesUsd;

function puellInput(prior, last, revenueOf = total) {
  const dates = datesEnding("2026-12-22", 400);
  return {
    now: NOW,
    asOf: dates.at(-1),
    revenue: dates.map((_, i) => revenueOf(i === dates.length - 1 ? last : prior)),
  };
}

const FEES_PRIOR = { issuanceUsd: 40e6, feesUsd: 0 };
const FEES_LAST = { issuanceUsd: 16e6, feesUsd: 20e6 };

export const D07 = {
  // issuance+fees ratio about 0.90 (score 0); issuance alone would be 0.40 (score +2)
  feesMatter: puellInput(FEES_PRIOR, FEES_LAST),
  issuanceOnly: puellInput(FEES_PRIOR, FEES_LAST, (d) => d.issuanceUsd),
  // ratio about 0.40 (score +2)
  low: puellInput(
    { issuanceUsd: 40e6, feesUsd: 10e6 },
    { issuanceUsd: 16e6, feesUsd: 4e6 },
  ),
};

// ---------- D-08 ----------
function ribbon(segments) {
  const hashrate = segments.flatMap(([len, v]) => Array(len).fill(v));
  return { now: NOW, asOf: "2026-12-22", hashrate };
}

export const D08 = {
  capitulation: ribbon([[100, 600], [40, 450]]),
  recovery: ribbon([[100, 600], [40, 450], [20, 700]]), // cross about 12 days before the end
};

// ---------- D-09 ----------
export const D09 = [
  { name: "VIX out of range", args: ["vix", 150, "2026-12-23", NOW] },
  { name: "FNG out of range", args: ["fng", 101, "2026-12-23", NOW] },
  { name: "BTC price out of range", args: ["btc", 500, "2026-12-24T00:00:00Z", NOW] },
  { name: "MVRV stale", args: ["mvrv", 1.5, "2026-12-18", NOW] },
];

export const D09_GOOD = ["vix", 18, "2026-12-23", NOW];

// ---------- S-05 / S-06 ----------
export const S05_NETFLOW = { now: NOW, value: 25000, asOf: "2026-12-23", manual: true };

export const S06 = {
  netliq: { now: NOW, asOf: "2026-12-16", weeks: [] },
  stablecoins: { now: NOW, asOf: "2026-12-22", series: [] },
};
