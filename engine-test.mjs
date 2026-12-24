import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, validateValue, scoreSignal, computeVerdict } from "./engine.js";
import * as F from "./fixtures.js";

const run = (scores, extra) => computeVerdict(F.verdictInput(scores, extra));

const close = (actual, expected, msg) =>
  assert.ok(
    typeof actual === "number" && Math.abs(actual - expected) < 1e-9,
    `${msg ?? "value"}: expected ${expected}, got ${actual}`,
  );

const unreadIds = (r) => r.unread.map((u) => (typeof u === "string" ? u : u.id));

function assertUnread(result, what) {
  assert.equal(result.score, null, `${what}: score`);
  assert.equal(result.status, "unread", `${what}: status`);
  assert.ok(typeof result.reason === "string" && result.reason.length > 0, `${what}: reason`);
}

test("5.5-1 mirror: 1,000 random vectors mirror label and composite", () => {
  assert.ok(CONFIG, "CONFIG is exported");
  const rand = F.rng(32);
  for (let i = 0; i < 1000; i++) {
    const raw = F.randomScores(rand);
    const neg = Object.fromEntries(
      Object.entries(raw).map(([k, v]) => [k, v === null ? null : v === 0 ? 0 : -v]),
    );
    const a = run(F.vector(raw));
    const b = run(F.vector(neg));
    assert.ok(a.label in F.MIRROR_LABEL, `unknown label ${a.label}`);
    assert.equal(b.label, F.MIRROR_LABEL[a.label], `vector ${i}: ${JSON.stringify(raw)}`);
    if (a.label !== "No read") close(b.composite, -a.composite, `vector ${i} composite`);
  }
});

test("5.5-2 net -1: any single -1 among zeros is Neutral", () => {
  for (const id of F.VOTING_IDS) {
    assert.equal(run(F.vector({ [id]: -1 })).label, "Neutral", id);
  }
});

test("5.5-3 monotonic: raising a read signal never lowers C", () => {
  const rand = F.rng(55);
  for (let i = 0; i < 500; i++) {
    const raw = F.randomScores(rand);
    const before = run(F.vector(raw));
    if (before.label === "No read") continue;
    for (const id of F.VOTING_IDS) {
      if (raw[id] === null || raw[id] === 2) continue;
      const after = run(F.vector({ ...raw, [id]: raw[id] + 1 }));
      assert.ok(after.composite >= before.composite - 1e-12, `vector ${i}, raised ${id}`);
    }
  }
});

test("5.5-4 unread: never counted as 0 and lowers coverage", () => {
  const partial = run(F.HYSTERESIS.withinMargin);
  close(partial.composite, 1 / 6, "unread members are left out of the cluster mean");
  for (const id of ["mayer", "puell"]) assert.ok(unreadIds(partial).includes(id), id);

  const full = run(F.vector());
  const missing = run(F.vector({ netliq: null, stablecoins: null }));
  close(full.coverage, 1, "full coverage");
  close(missing.coverage, 5.5 / F.TOTAL_WEIGHT, "one cluster unread");
});

test("5.5-5 strong: needs both coverage and two same-sign layers", () => {
  const ok = run(F.vector({}, 2));
  assert.equal(ok.label, "Strong bullish bias");

  const low = run(F.STRONG.lowCoverage);
  assert.ok(low.composite >= 0.45);
  assert.ok(low.coverage < 0.8);
  assert.equal(low.label, "Bullish bias");

  const single = run(F.STRONG.oneLayerSameSign);
  close(single.composite, 0.5, "composite");
  assert.ok(single.coverage >= 0.8, "isolates the same-sign condition");
  assert.equal(single.label, "Bullish bias");
});

test("5.5-6 hysteresis: one day holds, two days beyond margin change", () => {
  const neutral = { prevLabel: "Neutral" };

  const day1 = run(F.HYSTERESIS.beyond, neutral);
  assert.equal(day1.label, "Neutral");
  assert.equal(day1.pendingLabel, "Bullish bias");
  assert.equal(day1.outsideCount, 1);

  const day2 = run(F.HYSTERESIS.beyond, { ...neutral, prevOutsideCount: day1.outsideCount });
  assert.equal(day2.label, "Bullish bias");
  assert.equal(day2.pendingLabel ?? null, null);

  const margin = run(F.HYSTERESIS.withinMargin, { ...neutral, prevOutsideCount: 1 });
  assert.equal(margin.label, "Neutral", "inside the 0.05 margin");
  assert.equal(margin.outsideCount, 0);

  const tick = run(F.HYSTERESIS.beyond, { ...neutral, prevOutsideCount: 1, snapshot: false });
  assert.equal(tick.label, "Neutral", "no change outside a snapshot");

  const lost = run(F.STRONG.lowCoverage, { prevLabel: "Strong bullish bias" });
  assert.equal(lost.label, "Bullish bias", "loss of Strong applies immediately");
});

test("5.5-7 cancellation: regime +1 and fng -1 is Neutral", () => {
  const r = run(F.CANCELLATION.scores);
  close(r.composite, F.CANCELLATION.composite, "composite");
  assert.equal(r.label, "Neutral");
});

test("V-01 symmetric ladder", () => {
  for (const c of F.LADDER) {
    const r = run(c.scores);
    close(r.composite, c.composite, c.name);
    assert.equal(r.label, c.label, c.name);
    assert.equal(r.badge, "Unvalidated", `${c.name}: badge before M5`);
  }
});

test("V-02 normalise by read weight", () => {
  const r = run(F.vector({ netliq: null, stablecoins: null }, 2));
  close(r.composite, 1, "composite ignores unread weight");
  close(r.coverage, 5.5 / F.TOTAL_WEIGHT, "coverage");
});

test("V-03 cluster averaging and half-weight Sentiment", () => {
  close(run(F.vector({ dgs2: -2 })).composite, -1 / 27, "cluster mean");
  close(run(F.vector({ fng: -2 })).composite, -1 / 9, "Sentiment weight 0.5");
});

test("D-01 net liquidity units", () => {
  // The contract does not return the computed value, so this checks the
  // reference arithmetic and that validateValue reads netliq in $ millions.
  const { walcl, wdtgal, rrpontsyd, expectedMillions, expectedDisplay } = F.D01;
  assert.equal(Math.round(walcl - wdtgal - rrpontsyd * 1000), expectedMillions);
  assert.equal(`$${(expectedMillions / 1e6).toFixed(2)}T`, expectedDisplay);
  assert.equal(validateValue("netliq", expectedMillions, "2026-12-16", F.NOW).ok, true);
  assert.equal(validateValue("netliq", 5.9, "2026-12-16", F.NOW).ok, false);
});

test("D-03 changes count observations, not calendar days", () => {
  assert.equal(scoreSignal("dgs2", F.D03).score, 1);
});

test("D-05 H.4.1 is unusable before Friday", () => {
  const at = (now) => validateValue("netliq", F.D01.expectedMillions, F.D05.asOf, now);
  assert.equal(at(F.D05.wednesday).ok, false, "Wednesday");
  assert.equal(at(F.D05.thursday).ok, false, "Thursday");
  assert.equal(at(F.D05.friday).ok, true, "Friday");

  for (const now of [F.D05.wednesday, F.D05.thursday]) {
    assertUnread(scoreSignal("netliq", F.D05.withLatest(now)), `unpublished week at ${now}`);
    assert.equal(scoreSignal("netliq", F.D05.withoutLatest(now)).score, -2, `prior week at ${now}`);
  }
  assert.equal(
    scoreSignal("netliq", F.D05.withLatest(F.D05.friday)).score,
    2,
    "published week is used",
  );
});

test("D-07 Puell uses issuance plus fees", () => {
  assert.equal(scoreSignal("puell", F.D07.feesMatter).score, 0);
  assert.equal(scoreSignal("puell", F.D07.issuanceOnly).score, 2, "fixture depends on fees");
  assert.equal(scoreSignal("puell", F.D07.low).score, 2);
});

test("D-08 hash ribbon: recovery shows the cross, capitulation does not", () => {
  const text = (r) => `${r.status} ${r.reason}`;
  const claimsCross = (t) => /recover/i.test(t) && !/\b(no|not|without)\b[^.;]*recover/i.test(t);

  const down = scoreSignal("hash_ribbon", F.D08.capitulation);
  const up = scoreSignal("hash_ribbon", F.D08.recovery);
  assert.equal(down.score, null);
  assert.equal(up.score, null);
  assert.match(text(down), /capitulat/i);
  assert.equal(claimsCross(text(down)), false, text(down));
  assert.equal(claimsCross(text(up)), true, text(up));
});

test("D-09 bad range or stale value is unread with a reason", () => {
  for (const c of F.D09) {
    const r = validateValue(...c.args);
    assert.equal(r.ok, false, c.name);
    assert.equal(r.unread, true, c.name);
    assert.ok(r.reason?.length > 0, `${c.name}: reason`);
    assert.doesNotMatch(r.reason, /unknown series/, c.name);
  }
  const good = validateValue(...F.D09_GOOD);
  assert.equal(good.ok, true);
  assert.equal(good.unread, false);
});

test("D-12 explicit units: WALCL, WDTGAL, RRPONTSYD, DTWEXBGS", () => {
  assert.equal(scoreSignal("netliq", F.D12.rrpFalls).score, 2);
  assert.equal(scoreSignal("netliq", F.D12.rrpRises).score, -2);

  assert.equal(validateValue("dtwexbgs", 120, "2026-12-14", F.NOW).ok, true, "10 days old");
  assert.equal(validateValue("dtwexbgs", 120, "2026-12-09", F.NOW).ok, false, "stale");
  assert.equal(validateValue("dtwexbgs", 0, "2026-12-18", F.NOW).ok, false, "not above 0");

  const base = run(F.vector());
  const extra = run({ ...F.vector(), dtwexbgs: F.entry(2) });
  close(extra.composite, base.composite, "DTWEXBGS never votes");
});

test("S-05 netflow is context only", () => {
  const netflow = scoreSignal("netflow", F.S05_NETFLOW);
  assert.equal(netflow.score, null);
  assert.equal(netflow.manual, true);

  const base = run(F.vector());
  for (const value of [netflow, F.entry(2), F.entry(-2)]) {
    const r = run({ ...F.vector(), netflow: value });
    close(r.composite, base.composite, "composite");
    close(r.coverage, base.coverage, "coverage");
    assert.equal(r.label, base.label);
  }
});

test("S-06 unread inputs lower coverage and give a reason", () => {
  const netliq = scoreSignal("netliq", F.S06.netliq);
  const stable = scoreSignal("stablecoins", F.S06.stablecoins);
  assertUnread(netliq, "netliq");
  assertUnread(stable, "stablecoins");

  const r = run({ ...F.vector(), netliq, stablecoins: stable });
  close(r.coverage, 5.5 / F.TOTAL_WEIGHT, "coverage");
  for (const id of ["netliq", "stablecoins"]) assert.ok(unreadIds(r).includes(id), id);

  const onlyA = run(F.vector({
    ...F.set(Object.values(F.LAYERS.B).flat(), null),
    ...F.set(F.LAYERS.C.leverage, null),
    fng: null,
  }));
  assert.equal(onlyA.label, "No read");
});
