// @ts-check
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // Module boundary rule (README: "Modules communicate through service interfaces").
    // Inside src/modules/<name>/, another module may only be imported via its index.ts.
    // Allowed:   import { catalogService } from '../catalog/index.js'
    // Forbidden: import { CatalogRepository } from '../catalog/catalog.repository.js'
    files: ['src/modules/*/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^\\.\\./[^/.][^/]*/(?!index\\.js$).+',
              message: "Import other modules only through their public interface: '../<module>/index.js'.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/modules/*/__tests__/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^\\.\\./\\.\\./[^/.][^/]*/(?!index\\.js$).+',
              message: "Import other modules only through their public interface: '../../<module>/index.js'.",
            },
          ],
        },
      ],
    },
  },
);
