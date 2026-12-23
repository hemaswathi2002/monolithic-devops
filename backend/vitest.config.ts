import { configDefaults, defineConfig } from 'vitest/config';

// Two projects:
//  - unit:        *.test.ts      — no external services, runs anywhere.
//  - integration: *.int.test.ts  — needs real PostgreSQL + Redis
//                 (DATABASE_URL_TEST / REDIS_URL_TEST). Files run one at a time
//                 because they share one test database.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.ts', 'seed/**/*.test.ts', 'test/**/*.test.ts'],
          exclude: [...configDefaults.exclude, '**/*.int.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['src/**/*.int.test.ts', 'test/**/*.int.test.ts'],
          exclude: [...configDefaults.exclude],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
