/**
 * Whether to ask for this month's mileage.
 *
 * Cost per kilometre is a difference between two readings, so the product's
 * central number needs someone to look at their dashboard roughly once a month.
 * Nothing else can supply it: the Tesla integration is withdrawn, documents give
 * a reading only when one happens to be printed on them, and a car that is never
 * read produces a costs screen full of dashes.
 *
 * Pure, and separated from the cron for one reason: the whole feature is a
 * judgement about dates, and a judgement about dates written inline is a
 * judgement nobody checks at the end of February.
 */

/** How close to the end of the month to ask. */
const WINDOW_DAYS = 3;

/**
 * `Date.UTC` throughout, not the local-time constructor.
 *
 * `new Date(y, m + 1, 0).getUTCDate()` mixes the two: it builds midnight in the
 * server's zone and then reads the UTC day off it, which is the previous day's
 * number at any positive offset. The month came out one day short, the window
 * opened a day early, and it passed every test that ran in UTC — running the
 * suite under TZ=Pacific/Kiritimati is what showed it.
 */
function daysInMonth(now: Date): number {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
}

/** `YYYY-MM` — the dedupe key, so the reminder fires once per calendar month. */
export function monthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

export interface ReminderInput {
  now: Date;
  /** The most recent reading of any source, or null if there has never been one. */
  lastReadingAt: string | null;
  /** The month key this reminder last fired for, from `vehicle_alert_state`. */
  lastRemindedMonth: string | null;
}

export function shouldRemind(input: ReminderInput): boolean {
  const { now, lastReadingAt, lastRemindedMonth } = input;

  // Asking on the last day only means a missed cron run costs the whole month.
  // A window that opens three days out fires on the first run inside it, and the
  // month key below stops it firing again on the second and third.
  const remaining = daysInMonth(now) - now.getUTCDate();
  if (remaining > WINDOW_DAYS - 1) return false;

  if (lastRemindedMonth === monthKey(now)) return false;

  // Already recorded this month — a reading typed on the 4th is this month's
  // reading, and asking again would be asking for something already given.
  if (lastReadingAt) {
    const reading = new Date(lastReadingAt);
    if (
      reading.getUTCFullYear() === now.getUTCFullYear() &&
      reading.getUTCMonth() === now.getUTCMonth()
    ) {
      return false;
    }
  }

  return true;
}
