import { Transform } from 'class-transformer';

/** Trims and lower-cases emails before validation, so `A@x.com ` and `a@x.com` are one account. */
export const normalizeEmail = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  );

export const trim = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  );

/** Identifiers like document numbers and tax ids are compared upper-cased and trimmed. */
export const normalizeIdentifier = () =>
  Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  );
