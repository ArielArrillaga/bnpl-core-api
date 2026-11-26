import fc from 'fast-check';
import { canonicalJson, requestFingerprint } from './request-fingerprint.js';

describe('canonicalJson', () => {
  it('sorts object keys at every level and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,1]},"b":1}',
    );
  });

  it('drops undefined properties like JSON.stringify does', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(canonicalJson(undefined)).toBe('null');
  });

  it('is independent of key insertion order and round-trips through JSON', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (value) => {
        const reparsed: unknown = JSON.parse(JSON.stringify(value));
        expect(canonicalJson(reparsed)).toBe(canonicalJson(value));
        expect(JSON.parse(canonicalJson(value))).toEqual(reparsed);
      }),
    );
  });
});

describe('requestFingerprint', () => {
  it('is a 64-char hex SHA-256', () => {
    expect(requestFingerprint('post', '/v1/purchases', {})).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it('ignores key order but not values, method or path', () => {
    const base = requestFingerprint('POST', '/v1/purchases', { a: 1, b: 2 });
    expect(requestFingerprint('POST', '/v1/purchases', { b: 2, a: 1 })).toBe(
      base,
    );
    expect(
      requestFingerprint('POST', '/v1/purchases', { a: 1, b: 3 }),
    ).not.toBe(base);
    expect(requestFingerprint('PUT', '/v1/purchases', { a: 1, b: 2 })).not.toBe(
      base,
    );
    expect(requestFingerprint('POST', '/v1/payments', { a: 1, b: 2 })).not.toBe(
      base,
    );
  });
});
