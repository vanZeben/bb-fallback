import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "scripts/**/*.test.mjs"],
    // Never touch the real ~/.config mirror from tests.
    env: { BB_FALLBACK_SECRETS_FILE: join(tmpdir(), `bbf-test-secrets-${process.pid}.json`) },
  },
});
