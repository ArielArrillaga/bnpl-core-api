/**
 * Calendar dates (`YYYY-MM-DD`) for business rules such as due dates. A due
 * date is a day in the business's time zone, not an instant: 23:30 in Caracas
 * is already "tomorrow" in UTC, but the customer still bought "today".
 */
export type IsoDate = string;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar date of `instant` in `timeZone` (IANA name, e.g. America/Caracas). */
export function businessDate(instant: Date, timeZone: string): IsoDate {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** Pure calendar arithmetic, immune to DST and to the server's time zone. */
export function addDays(date: IsoDate, days: number): IsoDate {
  if (!ISO_DATE.test(date)) throw new RangeError(`Not an ISO date: ${date}`);
  const [year, month, day] = date.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  return utc.toISOString().slice(0, 10);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}
