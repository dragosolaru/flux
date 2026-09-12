import { describe, expect, it } from "vitest";
import { monthKey, shouldRemind } from "../odometer-reminder";

/**
 * When to ask for this month's mileage.
 *
 * The whole feature is a judgement about dates, and a judgement about dates is
 * the kind that is never wrong until the end of February. So the month lengths
 * below are real ones — 28, 29, 30 and 31 days — rather than a single month
 * standing in for all of them.
 *
 * The two failures to avoid are opposite and both bad: never asking, which
 * leaves the product's central figure permanently empty, and asking repeatedly,
 * which is what turns a useful reminder into a notification someone switches
 * off. The second is worse, because it cannot be undone.
 */
const decide = (now: string, lastReadingAt: string | null = null, lastRemindedMonth: string | null = null) =>
  shouldRemind({ now: new Date(now), lastReadingAt, lastRemindedMonth });

describe("the window at the end of the month", () => {
  it("is shut in the middle of the month", () => {
    expect(decide("2026-09-15T06:00:00Z")).toBe(false);
  });

  it("opens three days out rather than on the last day only", () => {
    // A missed cron run on the 30th would otherwise cost the whole month, and
    // the month key below is what stops the window firing three times.
    expect(decide("2026-09-27T06:00:00Z")).toBe(false);
    expect(decide("2026-09-28T06:00:00Z")).toBe(true);
    expect(decide("2026-09-29T06:00:00Z")).toBe(true);
    expect(decide("2026-09-30T06:00:00Z")).toBe(true);
  });

  it("lands on the right days in a 31-day month", () => {
    expect(decide("2026-08-28T06:00:00Z")).toBe(false);
    expect(decide("2026-08-29T06:00:00Z")).toBe(true);
    expect(decide("2026-08-31T06:00:00Z")).toBe(true);
  });

  it("lands on the right days in February", () => {
    // 2026 is not a leap year: February has 28 days, so the window is 26–28.
    expect(decide("2026-02-25T06:00:00Z")).toBe(false);
    expect(decide("2026-02-26T06:00:00Z")).toBe(true);
    expect(decide("2026-02-28T06:00:00Z")).toBe(true);
  });

  it("and in a leap February, where the 26th is no longer the end", () => {
    // 2028 has a 29th. Hard-coding "the 26th" would have asked a day early
    // every four years, and asking early is how a reminder gets ignored.
    expect(decide("2028-02-25T06:00:00Z")).toBe(false);
    expect(decide("2028-02-27T06:00:00Z")).toBe(true);
    expect(decide("2028-02-29T06:00:00Z")).toBe(true);
  });
});

describe("once per month, not once per day", () => {
  it("stays quiet for the rest of the window after it has fired", () => {
    expect(decide("2026-09-29T06:00:00Z", null, "2026-09")).toBe(false);
    expect(decide("2026-09-30T06:00:00Z", null, "2026-09")).toBe(false);
  });

  it("but asks again the following month", () => {
    expect(decide("2026-10-29T06:00:00Z", null, "2026-09")).toBe(true);
  });

  it("keys the dedupe by calendar month", () => {
    expect(monthKey(new Date("2026-09-30T23:00:00Z"))).toBe("2026-09");
    expect(monthKey(new Date("2026-10-01T00:00:00Z"))).toBe("2026-10");
  });
});

describe("a reading already given", () => {
  it("means there is nothing to ask for", () => {
    // Typed on the 4th, and that is this month's reading. Asking again would be
    // asking for something already supplied — the fastest way to have the
    // reminder switched off.
    expect(decide("2026-09-29T06:00:00Z", "2026-09-04T18:00:00Z")).toBe(false);
  });

  it("but last month's reading does not answer this month", () => {
    expect(decide("2026-09-29T06:00:00Z", "2026-08-30T18:00:00Z")).toBe(true);
  });

  it("and a reading from the same month a year earlier does not either", () => {
    // Comparing only the month number would have silenced every September.
    expect(decide("2026-09-29T06:00:00Z", "2025-09-29T18:00:00Z")).toBe(true);
  });
});

describe("a car with no readings at all", () => {
  it("is exactly who the reminder is for", () => {
    expect(decide("2026-09-30T06:00:00Z", null, null)).toBe(true);
  });
});
