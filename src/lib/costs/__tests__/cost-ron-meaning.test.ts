import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `energy_costs.cost_ron` is **this vehicle's share of the document, in RON**.
 *
 * Four writers disagreed about that, and nothing could tell — every one of them
 * put a plausible number into a money column. The pipeline wrote the attributed
 * share; `/api/costs` applied the ratio a second time on top of it, so a home
 * bill where the car took 30% was counted as 9%; a manual edit overwrote it with
 * the whole household bill; the demo seeder did the same. A type cannot catch
 * this — they are all `number`. A unit test on one writer cannot either, because
 * each is locally consistent. The disagreement only exists *between* them.
 *
 * So this file reads all four at once. The assertions are deliberately about the
 * shape of the arithmetic rather than its result: what went wrong was never a
 * miscalculation, it was two correct calculations of different things.
 */
function read(p: string) {
  return readFileSync(join(process.cwd(), p), "utf8");
}

const reader = read("src/app/api/costs/route.ts");
const pipeline = read("src/lib/costs/processor.ts");
const manualEdit = read("src/app/api/documents/[documentId]/route.ts");
const seeder = read("src/lib/mock/seed-history.ts");
const migration = read("supabase/migrations/054_cost_ron_means_one_thing.sql");

describe("the pipeline, which had it right", () => {
  it("stores the attributed figure, not the document total", () => {
    expect(pipeline).toContain("cost_ron: vehicleCostRon");
  });

  it("keeps the document total as issued, so nothing is lost by attributing", () => {
    // This is the whole reason "attributed" is the meaning that wins: the full
    // bill is still recoverable from the row. Choosing the other way round
    // would have made the attributed figure a per-read-site recomputation.
    expect(pipeline).toContain("original_amount: costTotal");
    expect(pipeline).toContain("exchange_rate: exchangeRate");
  });
});

describe("the reader", () => {
  it("does not attribute a second time", () => {
    // The removed line was:
    //   s + r.cost_ron * (r.vehicle_kwh_attributed / r.total_kwh)
    expect(reader).not.toMatch(/cost_ron \*\s*\(?\s*r?\.?vehicle_kwh_attributed/);
  });

  it("has one total, so every figure on the screen shares a base", () => {
    // Two totals is how the same page showed a cost per kilometre that did not
    // reconcile with its own petrol saving.
    expect(reader).not.toContain("attributedTotalCostRon");
    expect(reader).toContain("costPerKmBlended: totalKm > 0 && totalCostRon > 0");
  });

  it("no longer claims a per-source cost per kilometre", () => {
    // home cost / ALL km is not the cost per km of charging at home. Splitting
    // it honestly needs the km driven on home energy, and nothing records which
    // electrons moved a car.
    expect(reader).not.toContain("costPerKmHome");
    expect(reader).not.toContain("costPerKmPublic");
  });
});

describe("the manual edit", () => {
  it("re-applies the attribution ratio to the amount that was typed", () => {
    // What is typed is the amount printed on the bill. Storing that directly
    // let one edit charge a whole household's electricity to the car.
    expect(manualEdit).toContain("updates.cost_ron = costRon * fraction");
  });

  it("reads the ratio's two halves from the row when the edit omits them", () => {
    expect(manualEdit).toContain("select(\"id, total_kwh, vehicle_kwh_attributed\")");
    expect(manualEdit).toContain("parsed.data.total_kwh ?? row.total_kwh");
  });

  it("falls back to the whole amount rather than to zero", () => {
    // An unknown ratio means "we cannot say the car took less", which is the
    // conservative direction. A ratio of 0 would quietly erase the cost.
    expect(manualEdit).toMatch(/:\s*1;/);
  });
});

describe("the demo seeder", () => {
  it("seeds the car's share, not the household bill", () => {
    expect(seeder).toContain("cost_ron: Math.round(vehicleKwh * HOME_PRICE_RON_PER_KWH");
  });

  it("still seeds the household bill as the document total", () => {
    // Both numbers have to exist for the attribution to be demonstrable at all.
    expect(seeder).toContain("original_amount: Math.round(homeKwh * HOME_PRICE_RON_PER_KWH");
  });
});

describe("the database says so too", () => {
  it("because the next reader will look there before reading four files", () => {
    expect(migration).toContain("comment on column energy_costs.cost_ron");
    expect(migration).toMatch(/do NOT multiply/i);
  });

  it("and distinguishes the session column that means something else", () => {
    // charging_sessions.cost_ron is one session's full cost. A session has one
    // consumer, so there is no share to take — and conflating the two columns
    // is the next version of this bug.
    expect(migration).toContain("comment on column charging_sessions.cost_ron");
  });
});

describe("the window at the period edge", () => {
  it("counts a bill that overlaps the window rather than only one that starts inside it", () => {
    // An Aug 15 – Sep 15 bill used to vanish from September entirely, leaving
    // the month showing kilometres with no cost against them — which reads as
    // free driving, not as a missing bill.
    expect(reader).toContain('query.gte("period_end", parsed.data.from)');
  });

  it("includes the whole of the last day's trips", () => {
    // lte("started_at", "2026-09-30") compares against midnight, so the last
    // day's kilometres disappeared while its costs stayed.
    expect(reader).toContain('tripQuery.lte("started_at", endOfDay(parsed.data.to))');
    expect(reader).toContain("T23:59:59.999Z");
  });
});

describe("where the kilometres come from", () => {
  it("reads odometer_readings at all, which is the whole gap", () => {
    // This route only ever looked at `trips`, and a car nothing reads has none:
    // the Tesla integration is withdrawn and derivation needs telemetry. So
    // totalKm was 0 for precisely the people who pay, every cost-per-kilometre
    // figure was null for them, and the screen said "no data" about a car whose
    // mileage the driver had typed in twice.
    expect(reader).toContain('.from("odometer_readings")');
  });

  it("needs two readings, because one is a position and not a distance", () => {
    expect(reader).toContain("readings.length >= 2");
  });

  it("takes last minus first rather than summing gaps", () => {
    // The same number, and the difference cannot drift.
    expect(reader).toContain("readings[readings.length - 1]!.km - readings[0]!.km");
  });

  it("prefers the measured number over the derived one", () => {
    // A reading is what the driver saw on the dashboard; a derived trip is an
    // inference from snapshots.
    expect(reader).toMatch(/odometerKm != null && odometerKm > 0\s*\?\s*"odometer"\s*:\s*tripKm > 0\s*\?\s*"trips"\s*:\s*null/);
  });

  it("tells the screen which input is missing instead of leaving a dash", () => {
    // A dash is a dead end — nobody can tell a missing input from a broken
    // screen. And it never estimates: an assumed 15,000 km a year would fill
    // this page with numbers that look exactly like measurements.
    expect(reader).toContain("kmSource,");
    expect(reader).toContain("odometerReadings: readings.length");
  });

  it("applies the same end-of-day bound to readings as to trips", () => {
    expect(reader).toContain('readingQuery.lte("recorded_at", endOfDay(parsed.data.to))');
  });
});
