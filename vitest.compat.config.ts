import { defineConfig } from "vitest/config";

/** keepassxc-cli が必要。CI では apt で導入する。 */
export default defineConfig({
  test: { include: ["tests/compat/**/*.test.ts"], setupFiles: ["tests/setup.ts"], testTimeout: 60_000 },
});
