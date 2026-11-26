import {
  addDays,
  businessDate,
  businessDayRange,
  isValidTimeZone,
  startOfBusinessDay,
} from './business-date.js';

describe('businessDate', () => {
  it('uses the business time zone, not UTC', () => {
    // 2026-03-01 02:30 UTC is still 2026-02-28 22:30 in Caracas (UTC-4).
    const instant = new Date('2026-03-01T02:30:00Z');

    expect(businessDate(instant, 'America/Caracas')).toBe('2026-02-28');
    expect(businessDate(instant, 'UTC')).toBe('2026-03-01');
  });

  it('switches day exactly at local midnight', () => {
    expect(
      businessDate(new Date('2026-06-10T03:59:59Z'), 'America/Caracas'),
    ).toBe('2026-06-09');
    expect(
      businessDate(new Date('2026-06-10T04:00:00Z'), 'America/Caracas'),
    ).toBe('2026-06-10');
  });
});

describe('addDays', () => {
  it.each([
    ['2026-01-25', 14, '2026-02-08'],
    ['2028-02-15', 14, '2028-02-29'], // leap year
    ['2026-12-25', 14, '2027-01-08'], // year change
    ['2026-03-29', 0, '2026-03-29'],
    ['2026-03-10', -14, '2026-02-24'],
  ])('%s + %i days = %s', (date, days, expected) => {
    expect(addDays(date, days)).toBe(expected);
  });

  it('is not affected by daylight saving transitions', () => {
    // Europe/Madrid moves clocks forward on 2026-03-29; calendar math must not care.
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
  });

  it('rejects malformed dates', () => {
    expect(() => addDays('25/11/2026', 1)).toThrow(RangeError);
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA names and rejects garbage', () => {
    expect(isValidTimeZone('America/Caracas')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
  });
});

describe('startOfBusinessDay / businessDayRange', () => {
  it('Caracas (UTC-4, no DST): local midnight is 04:00Z', () => {
    expect(
      startOfBusinessDay('2026-11-25', 'America/Caracas').toISOString(),
    ).toBe('2026-11-25T04:00:00.000Z');
    const range = businessDayRange('2026-12-31', 'America/Caracas');
    expect(range.from.toISOString()).toBe('2026-12-31T04:00:00.000Z');
    expect(range.to.toISOString()).toBe('2027-01-01T04:00:00.000Z');
  });

  it('UTC and zones east of it', () => {
    expect(startOfBusinessDay('2026-11-25', 'UTC').toISOString()).toBe(
      '2026-11-25T00:00:00.000Z',
    );
    expect(startOfBusinessDay('2026-11-25', 'Asia/Tokyo').toISOString()).toBe(
      '2026-11-24T15:00:00.000Z',
    );
  });

  it('DST days are 23 or 25 hours long', () => {
    const spring = businessDayRange('2026-03-08', 'America/New_York');
    expect(spring.from.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(spring.to.getTime() - spring.from.getTime()).toBe(23 * 3_600_000);
    const fall = businessDayRange('2026-11-01', 'America/New_York');
    expect(fall.to.getTime() - fall.from.getTime()).toBe(25 * 3_600_000);
  });

  it('is the inverse of businessDate at the bounds', () => {
    const { from, to } = businessDayRange('2026-11-25', 'America/Caracas');
    expect(businessDate(from, 'America/Caracas')).toBe('2026-11-25');
    expect(businessDate(new Date(to.getTime() - 1), 'America/Caracas')).toBe(
      '2026-11-25',
    );
    expect(businessDate(to, 'America/Caracas')).toBe('2026-11-26');
  });
});
