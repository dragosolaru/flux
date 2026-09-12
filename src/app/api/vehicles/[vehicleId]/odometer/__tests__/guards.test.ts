import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The HTTP half of recording a mileage reading.
 *
 * The arithmetic moved into `src/lib/vehicle/record-odometer.ts` when the OCR
 * pipeline became a second writer, and it is unit-tested there. What is left
 * here is the part only this route decides: which status code each refusal gets,
 * and whether the refusal survives the trip to the client in a form the card can
 * turn into a sentence.
 *
 * Still source assertions, because the handler needs auth and Supabase — but
 * they are now about a translation, not about a calculation.
 */
const route = readFileSync(
  join(process.cwd(), "src/app/api/vehicles/[vehicleId]/odometer/route.ts"),
  "utf8",
);

describe("the route delegates the guards rather than keeping its own copy", () => {
  it("calls the shared writer", () => {
    expect(route).toContain('from "@/lib/vehicle/record-odometer"');
    expect(route).toContain("await recordReading(supabase, {");
  });

  it("and no longer carries the arithmetic", () => {
    // Two similar-looking guard blocks that must never diverge is exactly the
    // thing to have one of. The OCR path reads far more numbers than a human
    // types; guarding one entry point and not the other would leave the
    // product's central figure defended against typos only.
    expect(route).not.toContain("MAX_KM_PER_DAY");
    expect(route).not.toContain("86_400_000");
  });
});

describe("a refused reading", () => {
  it("is answered 422, so the client can tell it apart from a server fault", () => {
    // 500 would read as "try again", and retrying a typo produces the typo.
    expect(route).toMatch(/reason === "rejected"[\s\S]{0,700}status: 422/);
  });

  it("says which guard fired", () => {
    expect(route).toContain("result.rejection.code");
    expect(route).toContain("ODOMETER_DECREASED");
  });

  it("hands back the previous value so the message can be specific", () => {
    expect(route).toContain("previousKm: result.rejection.previousKm");
  });
});

describe("a double-submitted form", () => {
  it("is a conflict rather than two readings for one instant", () => {
    expect(route).toMatch(/reason === "duplicate"[\s\S]{0,200}status: 409/);
  });
});

describe("ownership", () => {
  it("is checked before anything is written", () => {
    expect(route).toContain('.eq("user_id", session.user.id)');
  });
});
