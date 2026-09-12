import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { checkRateLimit } from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { recordReading } from "@/lib/vehicle/record-odometer";

/**
 * A mileage reading, typed by hand.
 *
 * The other three sources in the spec — ITP certificates, service invoices and
 * a photo of the car's screen — arrive through the OCR pipeline and end up in
 * the same table, through the same `recordReading`, under the same two guards.
 * This is the one that needs no pipeline, and it is deliberately first: the
 * photo is not always to hand, and a field nobody can reach is a feature that
 * produces nothing.
 */
const bodySchema = z.object({
  km: z.number().min(0).max(2_000_000),
  /** Defaults to now. Accepted so a reading taken yesterday can be recorded. */
  recordedAt: z.string().datetime().optional(),
});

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

  const result = await recordReading(supabase, {
    vehicleId,
    km,
    recordedAt,
    source: "manual",
  });

  if (!result.ok) {
    // **422 rather than 500, and its own code.** Both refusals are almost
    // always a typo, and 500 would read as "try again" — retrying a typo
    // produces the typo. The card says which one fired, because a driver can
    // fix a mistake they are told about and can only retry one they are not.
    if (result.reason === "rejected") {
      return NextResponse.json(
        {
          message:
            result.rejection.code === "ODOMETER_DECREASED"
              ? "below-previous"
              : "implausible-jump",
          code: result.rejection.code,
          previousKm: result.rejection.previousKm,
          previousAt: result.rejection.previousAt,
        },
        { status: 422 },
      );
    }
    if (result.reason === "duplicate") {
      return NextResponse.json({ message: "already-recorded" }, { status: 409 });
    }
    return NextResponse.json({ message: "Failed to save reading" }, { status: 500 });
  }

  return NextResponse.json({ km, recordedAt }, { status: 201 });
}
