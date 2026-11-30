import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { missingFromSettings, mirrorPath, readMirror, writeMirror } from "../src/mirror.js";

describe("secrets mirror", () => {
  it("round-trips non-empty secrets in a 0600 file", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "bbf-")), "sub", "secrets.json");
    await writeMirror(path, { primaryToken: "p-test", fallbackToken: null, hubToken: "h-test" });
    expect(await readMirror(path)).toEqual({ primaryToken: "p-test", hubToken: "h-test" });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("reads a missing or broken file as empty", async () => {
    expect(await readMirror(join(tmpdir(), "does-not-exist-bbf.json"))).toEqual({});
  });

  it("restores only what bb lost", () => {
    expect(missingFromSettings({ primaryToken: "keep", hubToken: "" }, { primaryToken: "old", fallbackToken: "f", hubToken: "h" }))
      .toEqual({ fallbackToken: "f", hubToken: "h" });
  });

  it("honours the env override", () => {
    expect(mirrorPath({ BB_FALLBACK_SECRETS_FILE: "/x/y.json" })).toBe("/x/y.json");
    expect(mirrorPath({ XDG_CONFIG_HOME: "/c" })).toBe("/c/bb-fallback/secrets.json");
  });
});
