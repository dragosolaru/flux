import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The one place a mileage reading gets written.
 *
 * There are now two ways in — typed by hand, and lifted off a document by the
 * OCR pipeline — and they must not disagree about what a valid reading is. Cost
 * per kilometre is a difference between two readings, so a single bad one
 * poisons every figure after it, and the dangerous error is never a crash: it is
 * a plausible number. **79,449 misread as 794,490 looks entirely reasonable**,
 * nothing downstream can detect it, and an average quietly absorbs it.
 *
 * An odometer has two properties a typed or scanned number does not, and they
 * are the only defence available: it only ever increases, and it increases at a
 * rate a car can actually achieve. Guarding one entry point and not the other
 * would leave the product's central number defended against typos and open to
 * the machine that reads far more of them.
 */

/** Nobody drives this far in a day; past it, a digit was added. */
export const MAX_KM_PER_DAY = 1000;

export type RejectionCode = "ODOMETER_DECREASED" | "ODOMETER_JUMP";

export interface Reading {
  km: number;
  recorded_at: string;
}

export interface Rejection {
  code: RejectionCode;
  previousKm: number;
  previousAt: string;
}

/**
 * Pure, so it can be tested without a database, and so both callers can reason
 * about the same function rather than about two similar-looking blocks.
 *
 * `null` means accept. A first reading is always accepted: there is nothing to
 * compare it against, and refusing it would make the feature impossible to
 * start using.
 */
export function checkReading(
  km: number,
  recordedAt: string,
  last: Reading | null,
): Rejection | null {
  if (!last) return null;

  if (km < last.km) {
    return { code: "ODOMETER_DECREASED", previousKm: last.km, previousAt: last.recorded_at };
  }

  // Measured in days rather than assumed: two readings an hour apart and two a
  // month apart allow very different increases, and a fixed ceiling would
  // either reject the second or admit the first.
  //
  // **Floored at one full day**, which is not a rounding convenience. Without
  // it the ceiling is pro-rated inside a day, so 900 km recorded sixteen hours
  // after the last reading is refused — and 900 km in sixteen hours is
  // Bucharest to Vienna, not a typo. The constant means "nobody drives further
  // than this in a day", not "nobody sustains this rate", so any gap shorter
  // than a day still gets a day's allowance. A test written against the
  // intended meaning is what found this.
  const days = Math.max(
    (new Date(recordedAt).getTime() - new Date(last.recorded_at).getTime()) / 86_400_000,
    1,
  );
  if (km - last.km > MAX_KM_PER_DAY * days) {
    return { code: "ODOMETER_JUMP", previousKm: last.km, previousAt: last.recorded_at };
  }

  return null;
}

/** The reading immediately before `recordedAt`, which is what makes the checks possible. */
export async function previousReading(
  supabase: SupabaseClient,
  vehicleId: string,
  recordedAt: string,
): Promise<Reading | null> {
  const { data } = await supabase
    .from("odometer_readings")
    .select("km, recorded_at")
    .eq("vehicle_id", vehicleId)
    .lte("recorded_at", recordedAt)
    .order("recorded_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return (data as Reading | null) ?? null;
}

export type RecordResult =
  | { ok: true }
  | { ok: false; reason: "rejected"; rejection: Rejection }
  | { ok: false; reason: "duplicate" }
  | { ok: false; reason: "failed"; message: string };

export async function recordReading(
  supabase: SupabaseClient,
  input: {
    vehicleId: string;
    km: number;
    recordedAt: string;
    source: "manual" | "document" | "photo";
    confidence?: number | null;
  },
): Promise<RecordResult> {
  const last = await previousReading(supabase, input.vehicleId, input.recordedAt);
  const rejection = checkReading(input.km, input.recordedAt, last);
  if (rejection) return { ok: false, reason: "rejected", rejection };

  const { error } = await supabase.from("odometer_readings").insert({
    vehicle_id: input.vehicleId,
    km: input.km,
    recorded_at: input.recordedAt,
    source: input.source,
    confidence: input.confidence ?? null,
  });

  if (error) {
    // The unique index on (vehicle_id, recorded_at) turns a double-tapped form
    // — or the same document processed twice — into this rather than two
    // readings for one instant.
    if (error.code === "23505") return { ok: false, reason: "duplicate" };
    return { ok: false, reason: "failed", message: error.message };
  }

  return { ok: true };
}
