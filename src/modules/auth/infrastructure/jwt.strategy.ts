import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user.js';
import type { Env } from '../../../config/env.schema.js';
import { UsersService } from '../../users/application/users.service.js';

export const JWT_ISSUER = 'bnpl-core-api';
export const JWT_AUDIENCE = 'bnpl-core-api';

interface AccessTokenPayload {
  sub?: unknown;
}

/**
 * Verifies the bearer token (signature, algorithm, issuer, audience, expiry),
 * then loads the user on every request: a deleted user or a role change takes
 * effect immediately instead of waiting for the token to expire.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService<Env, true>,
    private readonly users: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: config.get('JWT_ACCESS_SECRET', { infer: true }),
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      ignoreExpiration: false,
    });
  }

  async validate(payload: AccessTokenPayload): Promise<AuthenticatedUser> {
    if (typeof payload.sub !== 'string') throw new UnauthorizedException();

    const user = await this.users.findById(payload.sub);
    if (!user) throw new UnauthorizedException();

    return { id: user.id, email: user.email, role: user.role };
  }
}
