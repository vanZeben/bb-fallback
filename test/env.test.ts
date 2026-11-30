import { describe, expect, it } from "vitest";
import { decideEnv, type EnvConfig } from "../src/env.js";

const base: EnvConfig = { enabled: true, hostIds: ["host-personal"], hasPrimary: true, hasFallback: true, hubToken: "hub" };
const PATH = "/api/v1/plugins/fallback/http";

describe("decideEnv", () => {
  it("sends the hub token as a header by default, keeping the claude.ai login", () => {
    const env = decideEnv("host-personal", base, PATH);
    expect(Object.fromEntries(env.map((e) => [e.name, e.value]))).toEqual({
      ANTHROPIC_BASE_URL: { serverPath: PATH },
      ANTHROPIC_CUSTOM_HEADERS: "x-fallback-hub: hub",
      ENABLE_TOOL_SEARCH: "true",
      _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "1",
    });
  });

  it("uses ANTHROPIC_AUTH_TOKEN when keepClaudeAiLogin is off", () => {
    const env = decideEnv("host-personal", { ...base, keepClaudeAiLogin: false }, PATH);
    expect(Object.fromEntries(env.map((e) => [e.name, e.value]))).toEqual({
      ANTHROPIC_BASE_URL: { serverPath: PATH },
      ANTHROPIC_AUTH_TOKEN: "hub",
      ENABLE_TOOL_SEARCH: "true",
      _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL: "1",
    });
  });

  it("leaves a host outside the allowlist completely untouched", () => {
    expect(decideEnv("host-work", base, PATH)).toEqual([]);
  });

  it.each([
    ["disabled", { enabled: false }],
    ["no primary token", { hasPrimary: false }],
    ["no fallback token", { hasFallback: false }],
    ["no hub token", { hubToken: null }],
    ["empty allowlist", { hostIds: [] }],
  ])("returns [] when %s", (_label, patch) => {
    expect(decideEnv("host-personal", { ...base, ...patch }, PATH)).toEqual([]);
  });
});
