import { envSchema } from './env.schema.js';

const validEnv = {
  DATABASE_URL: 'postgres://user:pass@localhost:5433/db',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
};

describe('envSchema', () => {
  it('applies defaults when optional variables are missing', () => {
    const env = envSchema.parse(validEnv);

    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      DATABASE_URL: validEnv.DATABASE_URL,
      LOG_LEVEL: 'info',
      CORS_ORIGINS: [],
      JWT_ACCESS_SECRET: validEnv.JWT_ACCESS_SECRET,
      JWT_ACCESS_TTL_SECONDS: 900,
      REFRESH_TOKEN_TTL_DAYS: 30,
      THROTTLE_LIMIT: 100,
      THROTTLE_AUTH_LIMIT: 10,
    });
  });

  it('coerces PORT from string', () => {
    expect(envSchema.parse({ ...validEnv, PORT: '8080' }).PORT).toBe(8080);
  });

  it('parses CORS_ORIGINS as a trimmed comma-separated list', () => {
    const env = envSchema.parse({
      ...validEnv,
      CORS_ORIGINS: 'http://a.test, http://b.test ,',
    });

    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'http://b.test']);
  });

  it('rejects a missing DATABASE_URL', () => {
    const { DATABASE_URL: _, ...rest } = validEnv;
    expect(envSchema.safeParse(rest).success).toBe(false);
  });

  it('rejects a DATABASE_URL that is not PostgreSQL', () => {
    const result = envSchema.safeParse({
      ...validEnv,
      DATABASE_URL: 'mysql://user:pass@localhost/db',
    });

    expect(result.success).toBe(false);
  });

  it('rejects an invalid PORT', () => {
    expect(envSchema.safeParse({ ...validEnv, PORT: '70000' }).success).toBe(
      false,
    );
  });

  it('rejects a JWT secret shorter than 32 characters', () => {
    const result = envSchema.safeParse({
      ...validEnv,
      JWT_ACCESS_SECRET: 'short-secret',
    });

    expect(result.success).toBe(false);
  });
});
