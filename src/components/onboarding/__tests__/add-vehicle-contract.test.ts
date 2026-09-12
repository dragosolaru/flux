import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The form and the route have to agree about what a vehicle is.
 *
 * They stopped agreeing silently. When the Tesla OAuth flow was removed the
 * route learned a `kind` — `real` for someone's own car, `demo` for a simulator
 * — and defaulted it to `real`. The form kept posting `scenarioId` and nothing
 * else, so it read as a well-formed request every time and the only visible
 * symptom was that the paid product had no way in.
 *
 * Nothing type-checks across this boundary: the body is JSON on one side and a
 * zod schema on the other, and `kind` is optional. So the agreement is pinned
 * here instead, as source assertions on both files at once — the failure mode is
 * a field one side forgets, and that is exactly what a shape check catches.
 */
const form = readFileSync(
  join(process.cwd(), "src/components/onboarding/AddVehicleModal.tsx"),
  "utf8",
);
const route = readFileSync(join(process.cwd(), "src/app/api/vehicles/route.ts"), "utf8");

describe("the route's vocabulary", () => {
  it("still has the two kinds the form offers", () => {
    expect(route).toContain('kind: z.enum(["real", "demo"])');
  });

  it("still accepts an opening reading", () => {
    expect(route).toContain("odometerKm");
  });
});

describe("the form", () => {
  it("sends which kind of vehicle this is", () => {
    // The bug: this line did not exist, so every car was created with the
    // route's default and the form's own toggle was invisible to the server.
    expect(form).toMatch(/body: JSON\.stringify\(\{[\s\S]{0,400}\bkind,/);
  });

  it("offers both kinds, not just one", () => {
    expect(form).toContain('["real", "demo"] as const');
  });

  it("starts on the driver's own car", () => {
    // A simulator is the thing you opt into. Defaulting the other way is how a
    // generated battery level gets shown to someone as their own.
    expect(form).toContain('useState<Kind>("real")');
  });

  it("sends a scenario only for a simulator", () => {
    expect(form).toMatch(/kind === "demo" \? \{ scenarioId: scenario \}/);
  });

  it("sends the opening mileage only for a real car", () => {
    expect(form).toMatch(/kind === "real" && km !== null \? \{ odometerKm: km \}/);
  });

  it("refuses a mileage that is not a number rather than dropping it", () => {
    // Silently discarding it would leave the driver believing it was saved,
    // and the first reading is the one every cost-per-km figure rests on.
    expect(form).toContain("error_odometer_invalid");
  });
});
