# Security

- **Secure by default**: a global guard requires a valid access token on every
  route; public routes opt out with `@Public()`. Roles are checked by a second
  global guard (`@Roles('ADMIN')`).
- **Access tokens**: HS256 JWT, 15 minutes, with `iss`/`aud` verified. The user
  is loaded on every request, so a role change or deleted account takes effect
  immediately.
- **Refresh tokens**: opaque, single use, stored as SHA-256 hashes, rotated on
  every refresh. **Reuse of a spent token revokes the whole token family**
  ([ADR 0006](adr/0006-jwt-access-and-rotating-refresh-tokens.md)).
- **Passwords**: argon2id. Login performs the same work for unknown emails and
  answers identically, so it does not reveal which accounts exist.
- Rate limiting per IP (100/min, and 10/min on `/v1/auth/*`), helmet, CORS
  allow-list, strict DTO whitelisting, secrets redacted from logs.
