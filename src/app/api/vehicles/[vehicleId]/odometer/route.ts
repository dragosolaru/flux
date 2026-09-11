import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

/**
 * A mileage reading, typed by hand.
 *
 * The other three sources in the spec — ITP certificates, service invoices and
 * a photo of the car's screen — all arrive through the OCR pipeline and end up
 * in the same table. This is the one that needs no pipeline, and it is
 * deliberately first: the photo is not always to hand, and a field nobody can
 * reach is a feature that produces nothing.
 */
const bodySchema = z.object({
  km: z.number().min(0).max(2_000_000),
  /** Defaults to now. Accepted so a reading taken yesterday can be recorded. */
  recordedAt: z.string().datetime().optional(),
});

/** Nobody drives this far in a day; past it, a digit was added. */
const MAX_KM_PER_DAY = 1000;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ vehicleId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const { vehicleId } = await params;
  if (!z.string().uuid().safeParse(vehicleId).success) {
    return NextResponse.json({ message: "Invalid vehicleId" }, { status: 400 });
  }

  if (!(await checkRateLimit(session.user.id, "odometer-write", 60))) {
    return NextResponse.json({ message: "Too many requests" }, { status: 429 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ message: "Invalid request" }, { status: 400 });
  }
  const { km } = parsed.data;
  const recordedAt = parsed.data.recordedAt ?? new Date().toISOString();

  const supabase = createSupabaseAdminClient();

  const { data: vehicle } = await supabase
    .from("vehicles")
    .select("id")
    .eq("id", vehicleId)
    .eq("user_id", session.user.id)
    .maybeSingle();
  if (!vehicle) {
    return NextResponse.json({ message: "Vehicle not found" }, { status: 404 });
  }

  // The previous reading, which is what makes the two checks below possible.
  const { data: prev } = await supabase
    .from("odometer_readings")
    .select("km, recorded_at")
    .eq("vehicle_id", vehicleId)
    .lte("recorded_at", recordedAt)
    .order("recorded_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const last = prev as { km: number; recorded_at: string } | null;

  if (last) {
    // **An odometer only ever increases.** A number below the last one is a
    // typo or a different car, never a journey.
    if (km < last.km) {
      return NextResponse.json(
        { message: "below-previous", code: "ODOMETER_DECREASED", previousKm: last.km },
        { status: 422 },
      );
    }

    // **And it increases at a plausible rate.** This is the check that catches
    // the dangerous error: 79.449 typed as 794.490 looks entirely reasonable
    // on its own and silently ruins every cost-per-kilometre figure after it.
    // A wrong number is worse than a missing one, so it is refused rather than
    // stored and averaged away.
    const days = Math.max(
      (new Date(recordedAt).getTime() - new Date(last.recorded_at).getTime()) / 86_400_000,
      1 / 24,
    );
    if (km - last.km > MAX_KM_PER_DAY * days) {
      return NextResponse.json(
        {
          message: "implausible-jump",
          code: "ODOMETER_JUMP",
          previousKm: last.km,
          previousAt: last.recorded_at,
        },
        { status: 422 },
      );
    }
  }

  const { error } = await supabase.from("odometer_readings").insert({
    vehicle_id: vehicleId,
    km,
    recorded_at: recordedAt,
    source: "manual",
  });

  if (error) {
    // The unique index on (vehicle_id, recorded_at) turns a double-tapped form
    // into this rather than two readings for one instant.
    if (error.code === "23505") {
      return NextResponse.json({ message: "already-recorded" }, { status: 409 });
    }
    return NextResponse.json({ message: "Failed to save reading" }, { status: 500 });
  }

  return NextResponse.json({ km, recordedAt }, { status: 201 });
}
