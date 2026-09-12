-- One meaning for energy_costs.cost_ron.
--
-- Four writers disagreed about this column and no test or type could tell,
-- because every one of them wrote a plausible number into a money column:
--
--   · the OCR pipeline wrote the vehicle's attributed share;
--   · /api/costs read that and applied the attribution ratio a SECOND time,
--     so a home bill where the car took 30% was counted as 9%;
--   · a manual edit overwrote it with the entire household bill;
--   · the demo seeder also wrote the entire household bill.
--
-- Attributed is the meaning that survives, because choosing it loses nothing:
-- original_amount x exchange_rate is the document as issued and stays on every
-- row. The reverse does not hold — a figure that must be recomputed at each
-- read site is a figure that will be recomputed differently at each read site.
--
-- Comments rather than a constraint: the invariant (cost_ron <= the full
-- converted total) is not checkable in SQL, since original_amount is in the
-- document's currency and the ratio lives in two other columns. The writers are
-- pinned by tests instead — see src/lib/costs/__tests__/cost-ron-meaning.test.ts.

comment on column energy_costs.cost_ron is
  'This vehicle''s share of the document, in RON. Already attributed: do NOT multiply by vehicle_kwh_attributed / total_kwh when reading. The document total as issued is original_amount * exchange_rate.';

comment on column energy_costs.original_amount is
  'The amount printed on the document, in original_currency — the whole bill, before any attribution to this vehicle.';

comment on column energy_costs.vehicle_kwh_attributed is
  'kWh of total_kwh judged to be this vehicle''s, from home charging sessions in the billing period. The ratio that produced cost_ron; kept for display and audit, not for re-deriving cost.';

-- A different column with a different meaning, commented so the two stop being
-- read as the same thing. A charging session has one consumer, so there is no
-- share to take.
comment on column charging_sessions.cost_ron is
  'The full cost of this one session, in RON. Unattributed by nature — a session belongs entirely to the vehicle that charged.';
