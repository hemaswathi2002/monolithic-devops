import path from 'node:path';

/**
 * npm scripts and Vitest always run with the backend package root as cwd, both in the
 * dev container (/app) and in a future production image. That makes cwd-relative paths
 * independent of whether the code runs from src/ (tsx) or dist/ (compiled).
 */
export const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
