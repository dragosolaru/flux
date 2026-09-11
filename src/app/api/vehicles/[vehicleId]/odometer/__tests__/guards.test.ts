import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The two checks that keep a wrong mileage out.
 *
 * Cost per kilometre is a difference between two readings, so one bad reading
 * poisons every figure after it — and the dangerous error is not a crash, it is
 * a plausible number. **79.449 typed as 794.490 looks entirely reasonable.**
 * Nothing downstream can detect it, and an average will quietly absorb it.
 *
 * An odometer has two properties a typed number does not, and they are the only
 * defence available:
 *
 *   · it only ever increases;
 *   · it increases at a rate a car can actually achieve.
 *
 * Pinned as source assertions because the arithmetic lives inside a route
 * handler that needs auth and Supabase. What matters is that both guards exist,
 * that they refuse rather than store-and-average, and that the refusal says
 * which one fired — a driver can fix a typo they are told about and can only
 * retry one they are not.
 */
const route = readFileSync(
  join(process.cwd(), "src/app/api/vehicles/[vehicleId]/odometer/route.ts"),
  "utf8",
);

describe("a reading below the previous one", () => {
  it("is refused, not stored", () => {
    expect(route).toContain("km < last.km");
    expect(route).toContain("ODOMETER_DECREASED");
  });

  it("is answered 422, so the client can tell it apart from a server fault", () => {
    // 500 would read as "try again", and retrying a typo produces the typo.
    expect(route).toMatch(/ODOMETER_DECREASED[\s\S]{0,200}status: 422/);
  });

  it("hands back the previous value so the message can be specific", () => {
    expect(route).toContain("previousKm: last.km");
  });
});

describe("a reading that implies an impossible rate", () => {
  it("is refused against a per-day ceiling", () => {
    expect(route).toContain("MAX_KM_PER_DAY");
    expect(route).toMatch(/km - last\.km > MAX_KM_PER_DAY \* days/);
  });

  it("measures the gap in days rather than assuming one", () => {
    // Two readings an hour apart and two a month apart allow very different
    // increases; a fixed ceiling would reject the second or admit the first.
    expect(route).toContain("86_400_000");
  });

  it("does not divide by zero when both readings share an instant", () => {
    // The floor is a fraction of a day, so a same-minute correction is bounded
    // rather than infinite.
    expect(route).toContain("1 / 24");
  });

  it("is its own code, not the same one as a decrease", () => {
    expect(route).toContain("ODOMETER_JUMP");
  });
});

describe("both guards need a previous reading", () => {
  it("and the first reading is therefore accepted as given", () => {
    // Nothing to compare against. Refusing it would make the feature
    // impossible to start using.
    expect(route).toContain("if (last) {");
  });
});

describe("a double-submitted form", () => {
  it("is a conflict rather than two readings for one instant", () => {
    // The unique index on (vehicle_id, recorded_at) is what makes this
    // reachable; without translating it the driver would see a 500.
    expect(route).toContain('"23505"');
    expect(route).toContain("already-recorded");
  });
});
