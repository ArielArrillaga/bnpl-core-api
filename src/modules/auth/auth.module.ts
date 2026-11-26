import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { JwtAuthGuard } from '../../common/auth/jwt-auth.guard.js';
import { RolesGuard } from '../../common/auth/roles.guard.js';
import type { Env } from '../../config/env.schema.js';
import { CreditModule } from '../credit/credit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './api/auth.controller.js';
import { MeController } from './api/me.controller.js';
import { AuthService } from './application/auth.service.js';
import { PasswordHasher } from './application/password-hasher.js';
import { RefreshTokensService } from './application/refresh-tokens.service.js';
import { RegistrationService } from './application/registration.service.js';
import { RefreshTokenEntity } from './infrastructure/refresh-token.entity.js';
import {
  JWT_AUDIENCE,
  JWT_ISSUER,
  JwtStrategy,
} from './infrastructure/jwt.strategy.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([RefreshTokenEntity]),
    PassportModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: {
          algorithm: 'HS256',
          expiresIn: config.get('JWT_ACCESS_TTL_SECONDS', { infer: true }),
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
        },
      }),
    }),
    UsersModule,
    CustomersModule,
    MerchantsModule,
    CreditModule,
  ],
  controllers: [AuthController, MeController],
  providers: [
    AuthService,
    RegistrationService,
    RefreshTokensService,
    PasswordHasher,
    JwtStrategy,
    // Order matters: authenticate first, then check roles.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
  exports: [RegistrationService],
})
export class AuthModule {}
