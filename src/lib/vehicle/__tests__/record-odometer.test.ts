import { describe, expect, it } from "vitest";
import { checkReading, MAX_KM_PER_DAY } from "../record-odometer";

/**
 * The two checks that keep a wrong mileage out.
 *
 * These were source assertions on the route handler while the arithmetic lived
 * inside it. It now lives in a pure function, because a second writer arrived —
 * the OCR pipeline — and two similar-looking guard blocks that must never
 * diverge are exactly the thing to have one of. So these run the arithmetic
 * instead of reading it.
 *
 * Cost per kilometre is a difference between two readings, so one bad reading
 * poisons every figure after it — and the dangerous error is not a crash, it is
 * a plausible number. **79,449 read as 794,490 looks entirely reasonable.**
 * Nothing downstream can detect it and an average will quietly absorb it, which
 * is why both guards refuse rather than store-and-average.
 */
const at = (iso: string) => iso;
const last = (km: number, iso: string) => ({ km, recorded_at: at(iso) });

describe("a first reading", () => {
  it("is accepted as given", () => {
    // Nothing to compare against. Refusing it would make the feature
    // impossible to start using.
    expect(checkReading(79_449, at("2026-09-12T08:00:00Z"), null)).toBeNull();
  });
});

describe("an odometer only ever increases", () => {
  it("so a reading below the previous one is refused", () => {
    const r = checkReading(70_000, at("2026-09-12T08:00:00Z"), last(79_449, "2026-09-01T08:00:00Z"));
    expect(r?.code).toBe("ODOMETER_DECREASED");
  });

  it("and the refusal carries the previous value, so the message can be specific", () => {
    const r = checkReading(70_000, at("2026-09-12T08:00:00Z"), last(79_449, "2026-09-01T08:00:00Z"));
    expect(r?.previousKm).toBe(79_449);
    expect(r?.previousAt).toBe("2026-09-01T08:00:00Z");
  });

  it("but an unchanged reading is not a decrease", () => {
    // A car that sat on the drive all week has the same number on it. That is
    // a fact about the week, not an error.
    expect(
      checkReading(79_449, at("2026-09-12T08:00:00Z"), last(79_449, "2026-09-05T08:00:00Z")),
    ).toBeNull();
  });
});

describe("and it increases at a rate a car can achieve", () => {
  it("catches the dangerous error — a digit added", () => {
    // The whole reason the guard exists. 794,490 is not a crash and not an
    // outlier a human would spot in a list; it is the same number with one
    // more digit.
    const r = checkReading(794_490, at("2026-09-12T08:00:00Z"), last(79_449, "2026-09-11T08:00:00Z"));
    expect(r?.code).toBe("ODOMETER_JUMP");
  });

  it("measures the gap in days rather than assuming one", () => {
    // 5,000 km is impossible in a day and unremarkable over a month. A fixed
    // ceiling would reject the second or admit the first.
    const overADay = checkReading(
      84_449,
      at("2026-09-12T08:00:00Z"),
      last(79_449, "2026-09-11T08:00:00Z"),
    );
    const overAMonth = checkReading(
      84_449,
      at("2026-09-12T08:00:00Z"),
      last(79_449, "2026-08-12T08:00:00Z"),
    );
    expect(overADay?.code).toBe("ODOMETER_JUMP");
    expect(overAMonth).toBeNull();
  });

  it("admits a long day that is merely a long day", () => {
    // 900 km in sixteen hours is Bucharest to Vienna, not a typo. This is the
    // assertion that found the bug: the ceiling used to be pro-rated inside a
    // day, so a real long drive recorded the same evening was refused. The
    // constant means "nobody drives further than this in a day", not "nobody
    // sustains this rate".
    expect(
      checkReading(80_349, at("2026-09-12T20:00:00Z"), last(79_449, "2026-09-12T04:00:00Z")),
    ).toBeNull();
  });

  it("gives any gap shorter than a day a full day's allowance", () => {
    const anHourLater = at("2026-09-12T09:00:00Z");
    const prev = last(79_449, "2026-09-12T08:00:00Z");
    expect(checkReading(79_449 + MAX_KM_PER_DAY, anHourLater, prev)).toBeNull();
    expect(checkReading(79_449 + MAX_KM_PER_DAY + 1, anHourLater, prev)?.code).toBe(
      "ODOMETER_JUMP",
    );
  });

  it("scales the ceiling by the gap, at the daily rate", () => {
    const twoDaysLater = at("2026-09-03T08:00:00Z");
    const prev = last(79_449, "2026-09-01T08:00:00Z");
    expect(checkReading(79_449 + 2 * MAX_KM_PER_DAY, twoDaysLater, prev)).toBeNull();
    expect(checkReading(79_449 + 2 * MAX_KM_PER_DAY + 1, twoDaysLater, prev)?.code).toBe(
      "ODOMETER_JUMP",
    );
  });

  it("still catches an added digit when both readings share an instant", () => {
    // The floor keeps the ceiling finite, so a same-minute correction is
    // bounded — and a correction that adds a digit is still caught.
    const sameInstant = at("2026-09-12T08:00:00Z");
    expect(
      checkReading(794_490, sameInstant, last(79_449, "2026-09-12T08:00:00Z"))?.code,
    ).toBe("ODOMETER_JUMP");
    expect(checkReading(79_460, sameInstant, last(79_449, "2026-09-12T08:00:00Z"))).toBeNull();
  });

  it("is its own code, not the same one as a decrease", () => {
    // They have different fixes, so they need different messages.
    const jump = checkReading(794_490, at("2026-09-12T08:00:00Z"), last(79_449, "2026-09-11T08:00:00Z"));
    const decrease = checkReading(70_000, at("2026-09-12T08:00:00Z"), last(79_449, "2026-09-11T08:00:00Z"));
    expect(jump?.code).not.toBe(decrease?.code);
  });
});
