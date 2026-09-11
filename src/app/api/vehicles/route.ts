import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { auth } from "@/lib/auth";
import { getBrand } from "@/lib/brands/registry";
import { createInitialSnapshot } from "@/lib/mock/seed";
import { saveSnapshot } from "@/lib/mock/persistence";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { ensureSupabaseUserId } from "@/lib/supabase/ensure-user";
import { listScenarios } from "@/lib/mock/scenarios";
import { canAddVehicle } from "@/lib/subscription";
import { checkRateLimit } from "@/lib/rate-limit";
import { logServer } from "@/lib/debug-log";

// GET /api/vehicles — list vehicles for the current user
// ?include_inactive=true returns all vehicles regardless of is_active
export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const userId = await ensureSupabaseUserId(session);
  if (!userId) {
    return NextResponse.json({ message: "Failed to resolve user" }, { status: 500 });
  }

  const url = new URL(req.url);
  const includeInactive = url.searchParams.get("include_inactive") === "true";

  const supabase = createSupabaseAdminClient();
  let query = supabase
    .from("vehicles")
    .select("id, brand, display_name, nickname, model, year, data_source, virtual_key_paired, is_active")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });

  if (!includeInactive) {
    query = query.eq("is_active", true);
  }

  const { data, error } = await query;

  if (error) {
    logServer("error", "vehicles/GET", error.message);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }

  const vehicles = data ?? [];

  // Fetch scenario IDs for mock vehicles in a single query
  const mockIds = vehicles.filter((v) => v.data_source === "mock").map((v) => v.id);
  const scenarioMap: Record<string, string | null> = {};
  if (mockIds.length > 0) {
    const { data: mockStates } = await supabase
      .from("mock_vehicle_state")
      .select("vehicle_id, scenario_id")
      .in("vehicle_id", mockIds);
    for (const row of mockStates ?? []) {
      scenarioMap[row.vehicle_id] = (row.scenario_id as string | null) ?? null;
    }
  }

  return NextResponse.json(
    vehicles.map((v: {
      id: string;
      brand: string;
      display_name: string;
      nickname: string | null;
      model: string | null;
      year: number | null;
      data_source: string;
      virtual_key_paired: boolean | null;
      is_active: boolean;
    }) => ({
      id: v.id,
      brand: v.brand,
      displayName: v.display_name,
      nickname: v.nickname ?? null,
      model: v.model ?? null,
      year: v.year ?? null,
      dataSource: v.data_source,
      virtualKeyPaired: v.virtual_key_paired ?? false,
      isActive: v.is_active,
      ...(v.data_source === "mock" && { scenarioId: scenarioMap[v.id] ?? null }),
    })),
  );
}

const addVehicleSchema = z.object({
  brand: z.literal("tesla"),
  nickname: z.string().min(1).max(40),
  model: z.string().min(1).max(60).optional(),
  year: z.number().int().min(2010).max(2030).optional(),
  /**
   * Which kind of vehicle. **Defaults to the driver's own car**, and that
   * default is the point.
   *
   * This route used to create simulators and nothing else — its own comment
   * said so, because a real car arrived through the Tesla OAuth flow. When that
   * flow was deleted the app was left unable to add the only kind of vehicle
   * the paid product is about: a record with documents and costs against it.
   */
  kind: z.enum(["real", "demo"]).default("real"),
  /** Only meaningful for a demo; a real car has no scenario to simulate. */
  scenarioId: z.string().default("commuter"),
  /**
   * Opening odometer, optional. Asked for here because it is the one moment the
   * driver is already looking at the car, and because two readings apart in
   * time are what make cost per kilometre possible at all — the first one has
   * to come from somewhere.
   */
  odometerKm: z.number().min(0).max(2_000_000).optional(),
});

// POST /api/vehicles — add your own car, or a simulator
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }

  const userId = await ensureSupabaseUserId(session);
  if (!userId) {
    return NextResponse.json({ message: "Failed to resolve user" }, { status: 500 });
  }

  // Tier limits bound the free plan, but a paid plan is otherwise an unbounded
  // insert — every added vehicle also seeds a year of mock history.
  if (!(await checkRateLimit(userId, "vehicle-write", 20))) {
    return NextResponse.json(
      { message: "Rate limit exceeded" },
      { status: 429, headers: { "Retry-After": "3600" } },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = addVehicleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { message: "Invalid request", errors: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { brand, nickname, model, year, kind, scenarioId, odometerKm } = parsed.data;

  const profile = getBrand(brand);
  if (!profile) {
    return NextResponse.json({ message: "Unknown brand" }, { status: 400 });
  }

  const scenarios = listScenarios();
  const scenario = scenarios.find((s) => s.id === scenarioId) ?? scenarios[0]!;

  const supabase = createSupabaseAdminClient();

  // Passed explicitly so the demo allowance and the real-car allowance stay
  // separate numbers — a driver trying two simulators has not used up the one
  // car their plan includes.
  const dataSource = kind === "demo" ? "mock" : "real";
  const vehicleCheck = await canAddVehicle(userId, dataSource);
  if (!vehicleCheck.allowed) {
    return NextResponse.json({ message: vehicleCheck.message }, { status: 402 });
  }

  const { data: vehicle, error: insertErr } = await supabase
    .from("vehicles")
    .insert({
      user_id: userId,
      brand,
      display_name: nickname,
      nickname,
      model: model ?? null,
      year: year ?? null,
      data_source: dataSource,
      is_active: true,
    })
    .select("id")
    .single();

  if (insertErr || !vehicle) {
    logServer("error", "vehicles/POST", insertErr?.message ?? "no vehicle returned");
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }

  // A simulator needs a state to tick; a real car needs the opposite — nothing
  // invented about it, ever. Seeding one for a real car is how a fabricated
  // battery level ends up presented as somebody's own reading.
  if (dataSource === "mock") {
    const snapshot = createInitialSnapshot(vehicle.id, nickname, brand, scenario.id, model ?? null);
    await saveSnapshot(vehicle.id, null, snapshot);
  }

  if (odometerKm != null) {
    const { error: odoErr } = await supabase.from("odometer_readings").insert({
      vehicle_id: vehicle.id,
      km: odometerKm,
      source: "manual",
    });
    // The car is created either way. Losing the opening reading is a missing
    // number the driver can retype; failing the whole request over it would
    // lose the car they just filled a form in for.
    if (odoErr) logServer("warn", "vehicles/POST", `odometer: ${odoErr.message}`);
  }

  return NextResponse.json({ id: vehicle.id }, { status: 201 });
}
