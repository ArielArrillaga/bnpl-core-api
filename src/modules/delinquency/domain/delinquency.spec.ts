import { CustomerStatus } from '../../customers/domain/customer-status.js';
import {
  BlockReason,
  canUnblock,
  daysBetween,
  daysOverdue,
  shouldBlock,
} from './delinquency.js';

describe('delinquency rules', () => {
  it('counts calendar days, across months and leap days', () => {
    expect(daysBetween('2026-11-25', '2026-11-29')).toBe(4);
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysBetween('2026-11-29', '2026-11-25')).toBe(-4);
  });

  it('is not overdue on the due date, 1 day overdue the day after', () => {
    expect(daysOverdue('2026-11-25', '2026-11-24')).toBe(0);
    expect(daysOverdue('2026-11-25', '2026-11-25')).toBe(0);
    expect(daysOverdue('2026-11-25', '2026-11-26')).toBe(1);
  });

  it.each([
    ['2026-11-26', false],
    ['2026-11-28', false], // day 3: still grace
    ['2026-11-29', true], // day 4: blocked
    ['2026-12-25', true],
  ])('due 2026-11-25, today %s: blocked = %s', (today, blocked) => {
    expect(shouldBlock('2026-11-25', today, 3)).toBe(blocked);
  });

  const blocked = {
    status: CustomerStatus.BLOCKED,
    blockedReason: BlockReason.DELINQUENCY,
    overdueInstallments: 0,
    pendingLateFees: 0,
  };

  it('unblocks only when nothing overdue and no late fee is left', () => {
    expect(canUnblock(blocked)).toBe(true);
    expect(canUnblock({ ...blocked, overdueInstallments: 1 })).toBe(false);
    expect(canUnblock({ ...blocked, pendingLateFees: 1 })).toBe(false);
  });

  it('never lifts other blocks, nor touches active or closed accounts', () => {
    expect(canUnblock({ ...blocked, blockedReason: 'FRAUD_REVIEW' })).toBe(
      false,
    );
    expect(canUnblock({ ...blocked, status: CustomerStatus.ACTIVE })).toBe(
      false,
    );
    expect(canUnblock({ ...blocked, status: CustomerStatus.CLOSED })).toBe(
      false,
    );
  });
});
