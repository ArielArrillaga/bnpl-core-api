import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../../common/auth/decorators.js';
import { AuthService } from '../application/auth.service.js';
import { RegistrationService } from '../application/registration.service.js';
import {
  LoginDto,
  RefreshTokenDto,
  RegisterCustomerDto,
  RegisteredCustomerResponse,
  RegisteredMerchantResponse,
  RegisterMerchantDto,
  TokenPairResponse,
} from './auth.dto.js';

/** Every route here is public and rate limited by the stricter "auth" budget. */
@ApiTags('auth')
@Public()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly registration: RegistrationService,
    private readonly auth: AuthService,
  ) {}

  /** Sign up as a customer. The credit line starts at 0 until an admin assigns a limit. */
  @Post('register/customer')
  registerCustomer(
    @Body() body: RegisterCustomerDto,
  ): Promise<RegisteredCustomerResponse> {
    return this.registration.registerCustomer(body);
  }

  /** Sign up as a merchant. Stays PENDING_APPROVAL until an admin sets the commission. */
  @Post('register/merchant')
  registerMerchant(
    @Body() body: RegisterMerchantDto,
  ): Promise<RegisteredMerchantResponse> {
    return this.registration.registerMerchant(body);
  }

  /** Exchange email and password for an access token and a refresh token. */
  @Post('login')
  @HttpCode(200)
  login(@Body() body: LoginDto): Promise<TokenPairResponse> {
    return this.auth.login(body.email, body.password);
  }

  /** Spend a refresh token for a new pair. Reusing a spent token revokes its whole family. */
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() body: RefreshTokenDto): Promise<TokenPairResponse> {
    return this.auth.refresh(body.refreshToken);
  }

  /** Revoke the refresh token's family. Always 204, so it reveals nothing about the token. */
  @Post('logout')
  @HttpCode(204)
  async logout(@Body() body: RefreshTokenDto): Promise<void> {
    await this.auth.logout(body.refreshToken);
  }
}
