import { bigintTransformer } from './bigint.transformer.js';

describe('bigintTransformer', () => {
  it('parses the string pg returns into a number', () => {
    expect(bigintTransformer.from('123456')).toBe(123456);
  });

  it('keeps null', () => {
    expect(bigintTransformer.from(null)).toBeNull();
  });

  it('accepts the largest safe integer', () => {
    expect(bigintTransformer.from(String(Number.MAX_SAFE_INTEGER))).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });

  it('refuses values that would lose precision', () => {
    expect(() => bigintTransformer.from('9007199254740993')).toThrow(
      RangeError,
    );
  });

  it('writes numbers unchanged', () => {
    expect(bigintTransformer.to(500)).toBe(500);
  });
});
