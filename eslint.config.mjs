// @ts-check
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', '.vscode-test/**', '*.vsix'],
  },

  // Base tier for every JS/TS file — no type information needed, fast.
  eslint.configs.recommended,
  tseslint.configs.recommended,

  // Type-aware tier: only for files covered by tsconfig.json. Adds the rules
  // where type information genuinely pays off (async safety, dead asserts)
  // while skipping the no-unsafe-* family, which is impractical for
  // YAML AST traversal (the `yaml` package types children as `any`) and
  // vi.mock-based test files.
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Async safety — the important ones for extension-host code
      // (activate()/deactivate(), event subscriptions, unhandled rejections).
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',

      // Dead code the compiler won't catch.
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/require-await': 'warn',

      // Allow the conventional `_`-prefixed throwaway args/vars.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
);
