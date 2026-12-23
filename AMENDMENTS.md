# Amendments to BTCUSD v3.2

Dated 23 December 2026. These amendments override the v3.2 spec
where they conflict.

## A-15 — Manual override for every input
Reverts V-07 (which removed all manual entry except the two paste
inputs).

Every input — voting and context — has a manual override control
on its card. Manual entry is a number field or a tri-state select,
matching the input's shape. A manually-entered value is marked
`manual` on the card and on the value itself.

A manual value may vote. When any voting input is manual, the
verdict badge shows "Manual" in addition to the evidence badge
(Unvalidated / Weak / Supported). The daily forward-log snapshot
records `manual_inputs: [signal ids]` for that day.

The backtest never uses manual values. The validation gate
(section 11.2) counts only auto-sourced days. Manual values
expire per section 3.7 staleness limits, same as auto. Pasted ETF
flows and netflow remain as before (sections 3.2 and 4.3):
context only, never vote.

## A-16 — Multiple source links per card
Every card shows at least two source links: the primary from
section 3.2 and the first named fallback. If a cross-check source
is named, it also appears as a link. Link text is the source
name; link target is the human-readable page (not the API URL)
so a user can read the value by hand if auto fails.

## A-17 — Never shutdown (clarification of section 1)
Section 1's "if a service stops being free, remove it and mark
its inputs unread. Never upgrade" is confirmed and clarified: the
terminal never becomes unusable. A source removal marks that input
unread, lowers coverage, and drops the verdict to "No read" if too
few layers are read — that is designed behaviour, not a shutdown.
The manual override (A-15) is the last-resort path for a gone
source. The fetcher never exits on a source failure; it records
the failure in `quality` and continues. The daily snapshot appends
to history.csv and forward_log.csv every day even if most sources
failed that day.
