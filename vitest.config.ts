import { defineConfig } from "vitest/config";

export default defineConfig({
  // Resolve packages the way Wrangler does for Workers, so tests run the same
  // build of `jose` (fetch-based) that ships in the deployed Worker.
  resolve: { conditions: ["workerd", "worker", "browser"] },
  ssr: { resolve: { conditions: ["workerd", "worker", "browser"], externalConditions: ["workerd", "worker", "browser"] } },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    server: { deps: { inline: ["jose"] } },
  },
});
