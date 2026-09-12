import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * How the reminder is wired into the daily job.
 *
 * The decision itself is unit-tested in `src/lib/vehicle/__tests__`. What is
 * pinned here is everything around it that could send a notification to the
 * wrong person or send it twice — the parts the pure function cannot see.
 */
const cron = readFileSync(
  join(process.cwd(), "src/app/api/cron/poll-vehicles/route.ts"),
  "utf8",
);

describe("who gets asked", () => {
  it("only owners of a real car", () => {
    // A simulator's odometer is invented. Asking its owner to check it is
    // asking them to confirm a number the app made up.
    expect(cron).toContain('if (vehicle.data_source !== "real") return false');
  });

  it("and only if they have a channel switched on", () => {
    expect(cron).toMatch(/remindOdometer[\s\S]{0,600}anyChannelEnabled\(prefs\)/);
  });

  it("in their own language", () => {
    expect(cron).toMatch(/translateNotification\(locale, "odometer_month_end\.title"/);
  });
});

describe("once per month", () => {
  it("is enforced by a month-keyed row, written after the send", () => {
    // Written after, so a failed send is retried tomorrow; keyed by month, so a
    // successful one is not repeated on the remaining days of the window.
    const sendAt = cron.indexOf("tag: \"odometer-month-end\"");
    const markAt = cron.indexOf("session_key: monthKey(now)");
    expect(sendAt).toBeGreaterThan(-1);
    expect(markAt).toBeGreaterThan(sendAt);
  });

  it("using the same alert-state table as the weather alerts", () => {
    expect(cron).toContain('alert_type: ODOMETER_REMINDER_TYPE');
    expect(cron).toContain('onConflict: "vehicle_id,alert_type"');
  });
});

describe("the job", () => {
  it("keeps the reminder out of the weather path", () => {
    // The reminder needs no vehicle state, and a real car has none to resolve —
    // gating it behind a resolved state is how it would never fire.
    expect(cron).toMatch(/Promise\.all\(\[\s*\n\s*alertFor\(supabase, v, state\),\s*\n\s*remindOdometer\(supabase, v, now\)/);
  });

  it("survives one vehicle's reminder failing", () => {
    expect(cron).toMatch(/remindOdometer\(supabase, v, now\)\.catch\(/);
  });

  it("shares one clock across the whole run", () => {
    // A run that crosses midnight would otherwise use two different months for
    // different vehicles in the same batch.
    expect(cron).toContain("const now = new Date();");
    expect(cron).toContain("remindOdometer(supabase, v, now)");
  });

  it("is still gated by the notifications flag, like every other send", () => {
    expect(cron).toContain("if (!notify) return { alerts: 0, remind: false }");
  });

  it("reports what it did", () => {
    expect(cron).toContain("reminded");
  });
});
