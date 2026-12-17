import { defineConfig } from "vitest/config";

/** 本物の鍵導出（Argon2）を何度も行うテストは、GitHub の遅い環境で30秒を超えることがある。 */
export default defineConfig({
  test: { include: ["tests/unit/**/*.test.ts"], setupFiles: ["tests/setup.ts"], testTimeout: 120_000 },
});
