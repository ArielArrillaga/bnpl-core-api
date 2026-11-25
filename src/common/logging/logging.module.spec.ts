import { resolveRequestId } from './logging.module.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('resolveRequestId', () => {
  it('keeps a safe incoming id', () => {
    expect(resolveRequestId('abc-123_X.y')).toBe('abc-123_X.y');
  });

  it.each([
    ['missing', undefined],
    ['an array (repeated header)', ['a', 'b']],
    ['containing a newline (log injection)', 'abc\n{"level":"fatal"}'],
    ['too long', 'x'.repeat(65)],
    ['empty', ''],
  ])('generates a UUID when the incoming id is %s', (_, incoming) => {
    expect(resolveRequestId(incoming)).toMatch(UUID);
  });
});
