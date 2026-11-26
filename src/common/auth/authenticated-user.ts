import type { Role } from './role.js';

/** What a request knows about its caller after authentication (`request.user`). */
export interface AuthenticatedUser {
  id: string;
  email: string;
  role: Role;
}

declare global {
  // Passport types `request.user` as Express.User; give it our shape.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface User extends AuthenticatedUser {}
  }
}
