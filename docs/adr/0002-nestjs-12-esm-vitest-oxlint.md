# ADR 0002 — NestJS 12 on ESM, with Vitest and oxlint

- Status: accepted
- Date: 2026-11-25

## Context

The original plan assumed NestJS 11 with CommonJS, Jest and ESLint. At project
start the current major is NestJS 12, whose CLI generates ESM projects with
Vitest and oxlint. Nest's own packages are ESM only.

## Decision

Use the NestJS 12 defaults: ESM (`"type": "module"`), Vitest for unit and e2e
tests, oxlint (type-aware) for linting, Prettier for formatting. HTTP stays on
the Express platform, as the target role specifies.

## Consequences

- Relative imports end in `.js`; `import.meta.dirname` replaces `__dirname`.
- Test doubles use `vi.fn()` / `vi.spyOn()`. The API mirrors Jest's, so the
  testing style is unchanged.
- Jest's ESM support is still experimental; Vitest runs ESM and TypeScript
  natively, with no transform configuration.
- oxlint is much faster than ESLint and type-aware through tsgolint, but has a
  smaller plugin ecosystem. If a needed rule is missing, ESLint can be added
  for that rule alone.
- NestJS 12 ships first-party `@nestjs/idempotency` and `@nestjs/outbox`. This
  project implements idempotency and the outbox itself on purpose, to show
  the mechanics (see the later ADRs). In a production team, the first-party
  packages would be evaluated first.

## Alternatives considered

- **NestJS 11 + Jest + ESLint (CommonJS)** — the most common setup in existing
  codebases, but one major version behind, and it would mean fighting the
  current tooling.
- **NestJS 12 + Vitest + ESLint** — familiar linting, with more configuration
  and slower runs for little benefit here.
