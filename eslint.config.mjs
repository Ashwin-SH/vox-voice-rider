import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import nextPlugin from "@next/eslint-plugin-next";

// Flat ESLint config. Real-bug rules are errors; rules whose "fix" could change
// runtime behavior (React hook deps) or are purely stylistic are warnings, so a lint
// pass never pressures a risky edit. Keep `next build` independent of linting.
export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "next-env.d.ts",
      "**/*.config.*",
      "test/**", // tests use node:test assertions; not app code
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
      "@next/next": nextPlugin,
    },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      // Behavior-neutral hygiene — surfaced, never forced.
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" }],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    // Ambient declaration files: `declare var` is the idiomatic way to declare a
    // global (as lib.dom.d.ts does), so `no-var` does not apply here.
    files: ["**/*.d.ts"],
    rules: { "no-var": "off", "@typescript-eslint/no-unused-vars": "off" },
  }
);
