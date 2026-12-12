import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const integrationDatabaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5433/corgtex_test?schema=public";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/web", import.meta.url)),
      "@corgtex/domain/modules": fileURLToPath(new URL("./packages/domain/src/modules/index.ts", import.meta.url)),
      "@corgtex/domain/sql-native-driver": fileURLToPath(new URL("./packages/domain/src/sql-native-driver.ts", import.meta.url)),
      "@corgtex/domain/practice-preview": fileURLToPath(new URL("./packages/domain/src/practice-preview.ts", import.meta.url)),
      "@corgtex/domain": fileURLToPath(new URL("./packages/domain/src/index.ts", import.meta.url)),
      "@corgtex/shared/work-item-events": fileURLToPath(new URL("./packages/shared/src/work-item-events.ts", import.meta.url)),
      "@corgtex/shared/telemetry": fileURLToPath(new URL("./packages/shared/src/telemetry.ts", import.meta.url)),
      "@corgtex/shared/telemetry-node": fileURLToPath(new URL("./packages/shared/src/telemetry-node.ts", import.meta.url)),
      "@corgtex/shared/release-metadata-node": fileURLToPath(new URL("./packages/shared/src/release-metadata-node.ts", import.meta.url)),
      "@corgtex/shared": fileURLToPath(new URL("./packages/shared/src/index.ts", import.meta.url)),
      "@corgtex/agents": fileURLToPath(new URL("./packages/agents/src/index.ts", import.meta.url)),
      "@corgtex/models": fileURLToPath(new URL("./packages/models/src/index.ts", import.meta.url)),
      "@corgtex/knowledge": fileURLToPath(new URL("./packages/knowledge/src/index.ts", import.meta.url)),
      "@corgtex/workflows": fileURLToPath(new URL("./packages/workflows/src/index.ts", import.meta.url)),
      "@corgtex/mcp": fileURLToPath(new URL("./packages/mcp/src/index.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    globals: true,
    hookTimeout: 60_000,
    testTimeout: 60_000,
    isolate: true,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["packages/**/*.test.ts", "apps/**/*.test.ts", "scripts/**/*.test.mjs"],
          exclude: ["**/node_modules/**", "**/*.integration.test.ts", "**/*.integration.test.mjs"],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["packages/**/*.integration.test.ts", "apps/**/*.integration.test.ts"],
          fileParallelism: false,
          globalSetup: ["./vitest.globalSetup.ts"],
          env: {
            DATABASE_URL: integrationDatabaseUrl,
            // Native source fixtures encrypt synthetic inputs. Keep test crypto
            // independent of developer secrets and hosted production credentials.
            ENCRYPTION_KEY: "a".repeat(64),
          },
        },
      },
    ],
  },
});
