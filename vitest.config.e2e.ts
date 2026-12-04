import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    // One PostgreSQL container for the run; every file gets its own database.
    globalSetup: ['./test/helpers/global-setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // One file at a time keeps memory use predictable on small machines.
    fileParallelism: false,
    // The application layer is exercised here, against a real database:
    // `pnpm test:e2e:cov` measures it (unit tests cover the pure domain).
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.spec.ts',
        'src/main.ts',
        'src/migrations/**',
        'src/scripts/**',
        'src/seeds/**',
        'src/common/database/data-source.ts',
      ],
      reportsDirectory: 'coverage/e2e',
      // Slightly below what CI measures, so a real drop fails the build.
      // The README badge states the `lines` value: change both together.
      thresholds: { statements: 89, branches: 70, functions: 93, lines: 90 },
      reporter: ['text-summary', 'lcov', 'json-summary'],
    },
  },
});
