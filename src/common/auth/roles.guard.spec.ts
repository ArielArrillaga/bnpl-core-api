import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Roles } from './decorators.js';
import { Role } from './role.js';
import { RolesGuard } from './roles.guard.js';

class AdminOnly {
  @Roles(Role.ADMIN)
  handler() {}

  open() {}
}

function contextFor(method: 'handler' | 'open', role?: string) {
  return {
    getHandler: () => AdminOnly.prototype[method],
    getClass: () => AdminOnly,
    switchToHttp: () => ({
      getRequest: () => ({ user: role ? { id: 'u1', role } : undefined }),
    }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  it('lets any signed-in user through when the route declares no roles', () => {
    expect(guard.canActivate(contextFor('open', Role.CUSTOMER))).toBe(true);
  });

  it('lets a user with a required role through', () => {
    expect(guard.canActivate(contextFor('handler', Role.ADMIN))).toBe(true);
  });

  it('rejects a user without the required role with 403', () => {
    expect(() =>
      guard.canActivate(contextFor('handler', Role.CUSTOMER)),
    ).toThrow(ForbiddenException);
  });

  it('rejects when there is no user at all', () => {
    expect(() => guard.canActivate(contextFor('handler'))).toThrow(
      ForbiddenException,
    );
  });
});
