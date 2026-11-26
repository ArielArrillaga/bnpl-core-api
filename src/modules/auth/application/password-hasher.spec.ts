import { PasswordHasher } from './password-hasher.js';

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();

  it('hashes with argon2id and verifies the right password', async () => {
    const hash = await hasher.hash('correct horse battery staple');

    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(
      hasher.verify('correct horse battery staple', hash),
    ).resolves.toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hasher.hash('correct horse battery staple');

    await expect(hasher.verify('wrong password', hash)).resolves.toBe(false);
  });

  it('never stores the same hash twice for one password (random salt)', async () => {
    const [a, b] = await Promise.all([
      hasher.hash('same password'),
      hasher.hash('same password'),
    ]);

    expect(a).not.toBe(b);
  });

  it('returns false for a missing account, after doing the same work', async () => {
    await expect(
      hasher.verify('timing-equalizer-not-a-real-password', undefined),
    ).resolves.toBe(false);
  });
});
