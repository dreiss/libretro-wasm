import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["build/", "dist/"] },
  js.configs.recommended,
  {
    // Runs in browsers and in Node.
    files: ["frontend/**/*.js"],
    languageOptions: { globals: globals["shared-node-browser"] },
  },
  {
    files: ["test/**/*.mjs", "eslint.config.js"],
    languageOptions: { globals: globals.node },
  },
];
