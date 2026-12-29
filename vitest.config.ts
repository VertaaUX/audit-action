import { defineConfig } from "vitest/config";

// The *.test.ts files run with node:test, so Vitest takes only *.vitest.ts.
export default defineConfig({
  test: {
    environment: "node",
    include: ["__tests__/*.vitest.ts"],
  },
});
