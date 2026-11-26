# ADR 0006 — Short-lived JWT access tokens and rotating opaque refresh tokens

- Status: accepted
- Date: 2026-11-25

## Context

The API serves a mobile app and must scale horizontally without sticky
sessions. A stolen long-lived token should not give lasting access.

## Decision

- **Access token**: HS256 JWT, 15 minutes, carrying only `sub`, with `iss`
  and `aud` verified. Built with `@nestjs/jwt` and `passport-jwt` behind a
  global guard: every route requires a token unless marked `@Public()`.
- **The user is loaded on every request** from the `sub` claim. Roles come from
  the database, so a role change or a deleted account takes effect at once.
- **Refresh token**: 32 random bytes (base64url), opaque, single use, 30 days.
  Stored only as a SHA-256 hash. A fast hash is enough for high-entropy
  random tokens; slow hashing is for passwords.
- **Rotation with reuse detection** (OAuth 2.0 Security BCP): each refresh
  spends the token and issues a new one in the same family. Presenting a token
  that was already spent revokes the whole family, so the attacker and the
  victim both have to sign in again. The row is locked (`FOR UPDATE`), so two
  concurrent refreshes cannot both succeed.
- **Passwords**: argon2id (`@node-rs/argon2`, OWASP minimum parameters).
  Login verifies a dummy hash when the email is unknown and returns the same
  `INVALID_CREDENTIALS` error, so neither timing nor body reveals which emails
  exist.
- **Rate limiting**: 10 requests per minute per IP on `/v1/auth/*`, on top of
  the global budget.

## Consequences

- Logout and theft detection work without a token blacklist. An access token
  stays valid until it expires (at most 15 minutes), which is why it is short.
- Each authenticated request costs one primary-key lookup.
- The reuse-detection write must commit even though the request fails: the
  rotation transaction returns an outcome and the error is thrown after the
  commit.
- Registration still answers `409 EMAIL_ALREADY_REGISTERED`, which reveals that
  an account exists. This is accepted for usability; login does not leak it.

## Alternatives considered

- **`@nestjs/authentication` (NestJS 12, first party)** — less code, but at
  version 0.1.x and rare in existing codebases; it also hides the mechanics
  this project wants to show.
- **Refresh tokens as JWTs** — cannot be revoked or rotated without server
  state anyway.
- **Server-side sessions** — need a shared store and cookies; a poor fit for
  a mobile API.
