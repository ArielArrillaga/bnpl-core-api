import { Injectable } from '@nestjs/common';
import { hash, hashSync, verify } from '@node-rs/argon2';

/**
 * argon2id with the library defaults (m = 19 MiB, t = 2, p = 1): OWASP's
 * minimum recommended parameters. Hashing runs off the event loop.
 */
@Injectable()
export class PasswordHasher {
  // Verified when the account does not exist, so "unknown email" costs the
  // same time as "wrong password" and does not reveal which emails exist.
  private readonly dummyHash = hashSync('timing-equalizer-not-a-real-password');

  hash(password: string): Promise<string> {
    return hash(password);
  }

  async verify(
    password: string,
    passwordHash: string | undefined,
  ): Promise<boolean> {
    const matches = await verify(passwordHash ?? this.dummyHash, password);
    return passwordHash !== undefined && matches;
  }
}
