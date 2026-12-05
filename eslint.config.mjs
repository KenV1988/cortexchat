// ESLint flat config (ESLint 9). One config at the repo root covers every
// workspace package; each package's `lint` script just runs `eslint` on its
// own sources and ESLint finds this file by walking up.
import tsPlugin from '@typescript-eslint/eslint-plugin';

const nodeGlobals = {
  process: 'readonly',
  console: 'readonly',
  URL: 'readonly',
  Buffer: 'readonly',
  fetch: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
};

export default [
  {
    ignores: ['**/dist/**', '**/build/**', '**/.next/**', '**/.next-*/**', '**/node_modules/**', '**/next-env.d.ts', 'apps/desktop/**', '**/drizzle/**'],
  },

  // TypeScript sources: parser, plugin and the recommended rule set
  // (includes the eslint:recommended rules that make sense for TypeScript).
  ...tsPlugin.configs['flat/recommended'].map((config) => ({ ...config, files: ['**/*.ts', '**/*.tsx'] })),
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },

  // Plain Node scripts and config files.
  {
    files: ['**/*.mjs', '**/*.js', '**/*.cjs'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'module', globals: nodeGlobals },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
];
