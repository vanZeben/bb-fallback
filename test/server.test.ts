import { createFakePluginHost, makeHostResponse } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import plugin from "../server.js";

const PERSONAL = "host-personal";
const WORK = "host-work";

async function load(settings: Record<string, string> = {}) {
  const host = createFakePluginHost({
    pluginId: "fallback",
    settings,
    sdk: { hosts: { list: async () => [makeHostResponse({ id: PERSONAL, name: "personal" }), makeHostResponse({ id: WORK, name: "work" })] } },
  });
  await plugin(host.bb);
  return host;
}
const env = (host: Awaited<ReturnType<typeof load>>, hostId: string) =>
  host.harness.resolveProviderEnv("claude-code", { threadId: "t", projectId: "p", hostId });

describe("plugin wiring", () => {
  it("registers the proxy routes (closed until enabled)", async () => {
    const host = await load();
    const res = await host.harness.fetchHttp("POST", "/v1/messages", { body: "{}" });
    expect(res.status).toBe(503); // disabled, but routed
    expect((await host.harness.fetchHttp("GET", "/v1/models")).status).toBe(503);
  });

  it("injects nothing until enabled, configured and the host is selected", async () => {
    const host = await load();
    expect(await env(host, PERSONAL)).toEqual([]);
    await host.harness.runCli(["account", "set", "primary", "--token", "tok-a"]);
    await host.harness.runCli(["account", "set", "fallback", "--token", "tok-b"]);
    await host.harness.runCli(["enable"]);
    expect(await env(host, PERSONAL)).toEqual([]); // not selected yet
    expect((await host.harness.runCli(["hosts", "add", PERSONAL])).exitCode).toBe(0);
    const entries = await env(host, PERSONAL);
    expect(entries.map((e) => e.name).sort()).toEqual(
      ["ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "ENABLE_TOOL_SEARCH", "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL"],
    );
    expect(entries.find((e) => e.name === "ANTHROPIC_BASE_URL")?.value).toEqual({ serverPath: "/api/v1/plugins/fallback/http" });
    const hub = entries.find((e) => e.name === "ANTHROPIC_CUSTOM_HEADERS")?.value as string;
    expect(hub).toMatch(/^x-fallback-hub: [0-9a-f]{64}$/);
    expect(await env(host, WORK)).toEqual([]); // the work machine is untouched
    await host.harness.runCli(["disable"]);
    expect(await env(host, PERSONAL)).toEqual([]);
  });

  it("validates host ids against known machines, accepts names, and removes", async () => {
    const host = await load();
    const bad = await host.harness.runCli(["hosts", "add", "nope"]);
    expect(bad.exitCode).not.toBe(0);
    expect(bad.stderr).toContain("Unknown machine");
    await host.harness.runCli(["hosts", "add", "personal"]); // by name -> id
    expect((await host.harness.runCli(["hosts", "list"])).stdout).toBe(PERSONAL);
    await host.harness.runCli(["hosts", "remove", PERSONAL]);
    expect((await host.harness.runCli(["hosts", "list"])).stdout).toContain("No machines");
  });

  it("never prints tokens, and clear removes routing", async () => {
    const host = await load();
    await host.harness.runCli(["account", "set", "primary", "--token", "sk-ant-oat01-SECRET-A"]);
    await host.harness.runCli(["account", "set", "fallback", "--token", "sk-ant-oat01-SECRET-B"]);
    const status = await host.harness.runCli(["status", "--json"]);
    expect(status.stdout).not.toContain("SECRET");
    expect(JSON.parse(status.stdout).accounts).toEqual({ primary: true, fallback: true });
    expect(host.harness.logEntries.map((e) => e.message).join("\n")).not.toContain("SECRET");
    await host.harness.runCli(["account", "clear", "fallback"]);
    expect(JSON.parse((await host.harness.runCli(["status", "--json"])).stdout).accounts.fallback).toBe(false);
  });

  it("rejects an unknown account name and the same token on both accounts", async () => {
    const host = await load();
    expect((await host.harness.runCli(["account", "set", "third", "--token", "x"])).exitCode).not.toBe(0);
    await host.harness.runCli(["account", "set", "primary", "--token", "same"]);
    expect((await host.harness.runCli(["account", "set", "fallback", "--token", "same"])).exitCode).not.toBe(0);
  });

  it("status reports the active account and holds", async () => {
    const host = await load();
    const s = JSON.parse((await host.harness.runCli(["status", "--json"])).stdout);
    expect(s).toMatchObject({ enabled: false, hostIds: [], active: "primary", heldUntil: { primary: null, fallback: null } });
  });
});
