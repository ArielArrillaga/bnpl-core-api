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

/**
 * The instant `date` begins in `timeZone`: 2026-11-25 in Caracas (UTC-4) is
 * 2026-11-25T04:00:00Z. Reports "for a day" need these bounds, because the
 * database stores instants.
 */
export function startOfBusinessDay(date: IsoDate, timeZone: string): Date {
  if (!ISO_DATE.test(date)) throw new RangeError(`Not an ISO date: ${date}`);
  const [year, month, day] = date.split('-').map(Number);
  const midnightUtc = Date.UTC(year, month - 1, day);
  // Shift by the zone's offset, then once more in case the first guess
  // landed on the other side of a DST change.
  let instant = midnightUtc - offsetMs(new Date(midnightUtc), timeZone);
  instant = midnightUtc - offsetMs(new Date(instant), timeZone);
  return new Date(instant);
}

/** [start, end) of a business day, as instants. */
export function businessDayRange(
  date: IsoDate,
  timeZone: string,
): { from: Date; to: Date } {
  return {
    from: startOfBusinessDay(date, timeZone),
    to: startOfBusinessDay(addDays(date, 1), timeZone),
  };
}

/** The zone's offset from UTC at `instant`, in ms (Caracas: -4 h). */
function offsetMs(instant: Date, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(instant)
      .map((part) => [part.type, Number(part.value)]),
  );
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}
