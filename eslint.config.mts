// @ts-check
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import tsParser from "@typescript-eslint/parser";
import prettierRecommendedConfig from "eslint-plugin-prettier/recommended";
import { defineConfig } from "eslint/config";

export default defineConfig(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      ".vscode-test/**",
      ".vitest/**",
      "*.vsix",
    ],
  },

  // Base tier for every JS/TS file — no type information needed, fast.
  eslint.configs.recommended,
  prettierRecommendedConfig,
  tseslint.configs.recommended,
  tseslint.configs.strict,
  {
    files: ["src/**/*.ts", "test/**/*.ts"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "chai",
              message:
                "No direct import from chai, use vitest or node:assert alternatives.",
            },
          ],
          patterns: [
            {
              group: ["./*", "../*", "../../*", "../../../*", "../../../../*"],
              message:
                "Do not use relative imports; use path aliases or absolute imports.",
            },
          ],
        },
      ],
      // Async safety — the important ones for extension-host code
      // (activate()/deactivate(), event subscriptions, unhandled rejections).
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",

      // `any` is deliberate in this codebase (yaml AST children, ajv error
      // objects, vi.mock stubs), so surface it without failing CI.
      "@typescript-eslint/no-explicit-any": "error",

      // Dead code the compiler won't catch.
      "@typescript-eslint/no-unnecessary-type-assertion": "error",
      "@typescript-eslint/require-await": "error",

      // Allow the conventional `_`-prefixed throwaway args/vars.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],

      // Set prettyer rules to warning.
      "prettier/prettier": ["warn"],
    },
  },
  {
    files: ["test/**/*.ts"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // `any` is deliberate in this codebase (yaml AST children, ajv error
      // objects, vi.mock stubs), so surface it without failing CI.
      "@typescript-eslint/no-explicit-any": "warn",

      // Some async are needed when mocking.
      "@typescript-eslint/require-await": "off",
    },
  },
);
