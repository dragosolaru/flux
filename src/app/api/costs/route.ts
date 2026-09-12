import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { ensureSupabaseUserId } from "@/lib/supabase/ensure-user";
import type { MonthlyBucket, CostAggregation } from "@/types/costs";
import { logServer } from "@/lib/debug-log";

// Static reference price (~Romanian national average). BNR does not provide fuel
// prices, so this is a fixed approximation used only for the petrol-vs-EV savings
// comparison — not shown as a live market figure.
const PETROL_PRICE_RON = 7.5;
const PETROL_L_PER_100KM = 7;
const PETROL_COST_PER_KM = (PETROL_PRICE_RON * PETROL_L_PER_100KM) / 100;

const QuerySchema = z.object({
  vehicleId: z.string().uuid(),
  from: z.string().optional(),
  to: z.string().optional(),
});

/**
 * **`energy_costs.cost_ron` is the amount attributed to this vehicle, in RON.**
 *
 * One meaning, decided here and enforced at every writer, because three of them
 * disagreed and the disagreement was invisible: the pipeline stored the
 * attributed share, this reader re-applied the attribution ratio on top of it
 * (so a home bill where the car took 30% was counted as 9%), and a manual edit
 * overwrote it with the whole bill.
 *
 * Attributed is the meaning that survives, for one reason: the full document
 * total is not lost by choosing it. `original_amount` × `exchange_rate` is the
 * bill as issued, and it is kept on every row. The reverse is not true — from a
 * full bill and a kWh ratio the attributed figure can only be recomputed, and a
 * figure that has to be recomputed at each read site is a figure that will be
 * recomputed differently at each read site. Which is what happened.
 */
interface EnergyCostRow {
  document_type: string;
  total_kwh: number | null;
  vehicle_kwh_attributed: number | null;
  /** Already this vehicle's share. Do not multiply by the ratio again. */
  cost_ron: number;
  period_start: string;
}

/**
 * An inclusive upper bound on a bare date means the whole of that day.
 *
 * `lte("started_at", "2026-09-30")` compares against midnight, so every trip
 * that day is outside the window — the last day's kilometres vanish while its
 * costs remain, and cost per kilometre comes out high for no visible reason.
 */
function endOfDay(bound: string): string {
  return bound.length === 10 ? `${bound}T23:59:59.999Z` : bound;
}

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const parsed = QuerySchema.safeParse({
    vehicleId: searchParams.get("vehicleId"),
    from: searchParams.get("from") ?? undefined,
    to: searchParams.get("to") ?? undefined,
  });

  if (!parsed.success) return NextResponse.json({ message: "vehicleId required" }, { status: 400 });

  const userId = await ensureSupabaseUserId(session);
  if (!userId) return NextResponse.json({ message: "Failed to resolve user" }, { status: 500 });

  const supabase = createSupabaseAdminClient();

  const { data: vehicle } = await supabase
    .from("vehicles")
    .select("id")
    .eq("id", parsed.data.vehicleId)
    .eq("user_id", userId)
    .single();

  if (!vehicle) return NextResponse.json({ message: "Vehicle not found" }, { status: 404 });

  let query = supabase
    .from("energy_costs")
    .select("document_type, total_kwh, vehicle_kwh_attributed, cost_ron, period_start")
    .eq("vehicle_id", parsed.data.vehicleId)
    .order("period_start", { ascending: false });

  // A billing period is a span, so the test is overlap, not containment. Asking
  // only whether `period_start` falls inside the window drops a bill that
  // straddles the edge — an Aug 15 – Sep 15 bill disappears from September
  // entirely, and September then shows kilometres with no cost against them,
  // which reads as a month of free driving rather than as a missing bill.
  if (parsed.data.from) query = query.gte("period_end", parsed.data.from);
  if (parsed.data.to) query = query.lte("period_start", parsed.data.to);

  const { data: rows, error } = await query;
  if (error) {
    logServer("error", "costs", error.message);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }

  const costs = (rows ?? []) as EnergyCostRow[];

  const totalCostRon = costs.reduce((s, r) => s + r.cost_ron, 0);
  const totalKwh = costs.reduce((s, r) => s + (r.vehicle_kwh_attributed ?? r.total_kwh ?? 0), 0);
  const homeRows = costs.filter(r => r.document_type === "home_bill");
  const publicRows = costs.filter(r => r.document_type === "public_receipt");
  const homeKwh = homeRows.reduce((s, r) => s + (r.vehicle_kwh_attributed ?? r.total_kwh ?? 0), 0);
  const publicKwh = publicRows.reduce((s, r) => s + (r.vehicle_kwh_attributed ?? r.total_kwh ?? 0), 0);
  const homeCostRon = homeRows.reduce((s, r) => s + r.cost_ron, 0);
  const publicCostRon = publicRows.reduce((s, r) => s + r.cost_ron, 0);

  // Monthly trend (last 12 months)
  const buckets = new Map<string, MonthlyBucket>();
  for (const row of costs) {
    const month = row.period_start.slice(0, 7);
    const existing = buckets.get(month) ?? { month, costRon: 0, kwh: 0, homeKwh: 0, publicKwh: 0 };
    existing.costRon += row.cost_ron;
    const kwh = row.vehicle_kwh_attributed ?? row.total_kwh ?? 0;
    existing.kwh += kwh;
    if (row.document_type === "home_bill") existing.homeKwh += kwh;
    else existing.publicKwh += kwh;
    buckets.set(month, existing);
  }

  const monthlyTrend = Array.from(buckets.values()).sort((a, b) => a.month.localeCompare(b.month));

  // Fetch km driven in the same date window as the costs.
  // trips.started_at aligns with billing period_start.
  // Prefer distance_km; fall back to end_odometer_km - start_odometer_km for
  // trips where distance_km was not stored but odometer readings were captured.
  let tripQuery = supabase
    .from("trips")
    .select("distance_km, start_odometer_km, end_odometer_km")
    .eq("vehicle_id", parsed.data.vehicleId);
  if (parsed.data.from) tripQuery = tripQuery.gte("started_at", parsed.data.from);
  if (parsed.data.to) tripQuery = tripQuery.lte("started_at", endOfDay(parsed.data.to));

  const { data: trips } = await tripQuery;
  const tripKm = (trips ?? []).reduce(
    (s: number, t: { distance_km: number | null; start_odometer_km: number | null; end_odometer_km: number | null }) => {
      const km =
        t.distance_km ??
        (t.end_odometer_km != null && t.start_odometer_km != null
          ? t.end_odometer_km - t.start_odometer_km
          : null);
      return s + (km ?? 0);
    },
    0,
  );

  // **Odometer readings, which is where a real car's kilometres actually are.**
  //
  // This route only ever looked at `trips`, and a car nothing reads has none —
  // the Tesla integration is withdrawn and derivation needs telemetry. So
  // `totalKm` was 0 for precisely the people who pay, every cost-per-kilometre
  // figure was null for them, and the screen said "no data" about a car whose
  // mileage the driver had typed in twice.
  let readingQuery = supabase
    .from("odometer_readings")
    .select("km, recorded_at")
    .eq("vehicle_id", parsed.data.vehicleId)
    .order("recorded_at", { ascending: true });
  if (parsed.data.from) readingQuery = readingQuery.gte("recorded_at", parsed.data.from);
  if (parsed.data.to) readingQuery = readingQuery.lte("recorded_at", endOfDay(parsed.data.to));

  const { data: readingRows } = await readingQuery;
  const readings = (readingRows ?? []) as { km: number }[];

  // Last minus first, not a sum of gaps: they are the same number, and the
  // difference cannot drift. Two readings are the minimum — one reading is a
  // position, not a distance.
  const odometerKm =
    readings.length >= 2 ? readings[readings.length - 1]!.km - readings[0]!.km : null;

  // Readings win when there are enough of them. They are what the driver saw on
  // the dashboard; a derived trip is an inference from snapshots, and where both
  // exist the measured number is the one to divide by.
  const kmSource: "odometer" | "trips" | null =
    odometerKm != null && odometerKm > 0 ? "odometer" : tripKm > 0 ? "trips" : null;
  const totalKm = kmSource === "odometer" ? odometerKm! : kmSource === "trips" ? tripKm : 0;

  // `totalCostRon` is the base for everything below. There is no second,
  // separately-attributed total any more: the rows already hold this vehicle's
  // share, so the sum of them is it. The savings chip and the cost-per-kilometre
  // chip used to be computed from two different totals, which is how the same
  // screen could show a cost per kilometre that did not reconcile with its own
  // saving.
  const result: CostAggregation & {
    petrolEquivalentCostRon: number;
    totalKm: number;
    kmSource: "odometer" | "trips" | null;
    odometerReadings: number;
  } = {
    totalCostRon,
    totalKwh,
    homeKwh,
    publicKwh,
    homeCostRon,
    publicCostRon,
    costPerKmBlended: totalKm > 0 && totalCostRon > 0 ? totalCostRon / totalKm : null,
    whPerKm: totalKm > 0 && totalKwh > 0 ? (totalKwh * 1000) / totalKm : null,
    monthlyTrend,
    petrolEquivalentCostRon: PETROL_COST_PER_KM * totalKm,
    totalKm,
    // So the screen can say what is missing instead of "—". A dash is a dead
    // end; "add a second reading" is an instruction someone can follow, and it
    // is the difference between a gap that looks like a bug and one that looks
    // like a next step.
    kmSource,
    odometerReadings: readings.length,
  };

  return NextResponse.json(result);
}
