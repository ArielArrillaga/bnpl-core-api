import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AppError } from '../../../common/errors/app-error.js';
import { ErrorCode } from '../../../common/errors/error-code.js';
import type { Env } from '../../../config/env.schema.js';
import { UsersService } from '../../users/application/users.service.js';
import { PasswordHasher } from './password-hasher.js';
import {
  type IssuedRefreshToken,
  RefreshTokensService,
} from './refresh-tokens.service.js';

export interface TokenPair {
  tokenType: 'Bearer';
  accessToken: string;
  /** Access token lifetime in seconds. */
  expiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

@Injectable()
export class AuthService {
  private readonly accessTtlSeconds: number;

  constructor(
    private readonly users: UsersService,
    private readonly hasher: PasswordHasher,
    private readonly jwt: JwtService,
    private readonly refreshTokens: RefreshTokensService,
    config: ConfigService<Env, true>,
  ) {
    this.accessTtlSeconds = config.get('JWT_ACCESS_TTL_SECONDS', {
      infer: true,
    });
  }

  /**
   * The password is always verified, even for an unknown email, and both
   * failures return the same error: neither timing nor body reveals which
   * emails are registered.
   */
  async login(email: string, password: string): Promise<TokenPair> {
    const user = await this.users.findByEmail(email);
    const valid = await this.hasher.verify(password, user?.passwordHash);

    if (!user || !valid) {
      throw new AppError(
        ErrorCode.INVALID_CREDENTIALS,
        'Invalid email or password.',
      );
    }

    return this.tokenPair(user.id, await this.refreshTokens.issue(user.id));
  }

  async refresh(refreshToken: string): Promise<TokenPair> {
    const { userId, next } = await this.refreshTokens.rotate(refreshToken);
    return this.tokenPair(userId, next);
  }

  logout(refreshToken: string): Promise<void> {
    return this.refreshTokens.revokeFamilyOf(refreshToken);
  }

  private async tokenPair(
    userId: string,
    refresh: IssuedRefreshToken,
  ): Promise<TokenPair> {
    // Only the subject: roles are read from the database on each request.
    const accessToken = await this.jwt.signAsync({ sub: userId });
    return {
      tokenType: 'Bearer',
      accessToken,
      expiresIn: this.accessTtlSeconds,
      refreshToken: refresh.token,
      refreshTokenExpiresAt: refresh.expiresAt,
    };
  }
}
