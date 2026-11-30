// fallback — keep Claude Code threads on selected machines running
// when the primary Claude subscription hits its limit, by proxying their
// Anthropic traffic through this server and failing over to a second account.
//
// Machines that are not in the hostIds allowlist get no env contribution at all.
import { randomBytes } from "node:crypto";
import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { decideEnv, proxyBasePath } from "./src/env.js";
import { createProxy, type ProxyConfig } from "./src/proxy.js";
import { missingFromSettings, mirrorPath, readMirror, writeMirror } from "./src/mirror.js";
import { isHeld, normalizeState, pickAccount, type AccountName } from "./src/state.js";

const CONFIG_KEY = "config";
const STATE_KEY = "hold-state";

interface StoredConfig {
  enabled: boolean;
  hostIds: string[];
  keepClaudeAiLogin: boolean;
}

export default async function plugin(bb: BbPluginApi) {
  // Secrets live in BB's 0600 secrets files (settings with `secret: true`),
  // never in kv, logs, or responses.
  const settings = bb.settings.define({
    primaryToken: { type: "string", label: "Primary Claude token", secret: true, description: "From `claude setup-token`. Set with `bb fallback account set primary --token-stdin`." },
    fallbackToken: { type: "string", label: "Fallback Claude token", secret: true, description: "From `claude setup-token` on the fallback account." },
    hubToken: { type: "string", label: "Hub token", secret: true, description: "Generated automatically; machines present it to the proxy." },
  });

  // Restore anything bb dropped (a remove + reinstall wipes plugin secrets)
  // from the durable mirror, then keep the mirror in step.
  const mirrorFile = mirrorPath();
  const syncMirror = async (values: Record<string, unknown>) => {
    try {
      await writeMirror(mirrorFile, values as never);
    } catch (error) {
      bb.log.warn(`could not write secrets mirror: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  let initial = await settings.get();
  const restore = missingFromSettings(initial, await readMirror(mirrorFile));
  if (Object.keys(restore).length > 0) {
    try {
      initial = await settings.experimental_set(restore);
      bb.log.info(`restored ${Object.keys(restore).join(", ")} from the secrets mirror`);
    } catch (error) {
      bb.log.error(`could not restore secrets: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!initial.hubToken) {
    try {
      initial = await settings.experimental_set({ hubToken: randomBytes(32).toString("hex") });
    } catch (error) {
      // Fail closed: without a stored hub token no machine gets routed.
      bb.log.error(`could not store hub token: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await syncMirror(initial);

  const readConfig = async (): Promise<StoredConfig> => {
    const raw = await bb.storage.kv.get<Partial<StoredConfig>>(CONFIG_KEY);
    return {
      enabled: raw?.enabled === true,
      hostIds: Array.isArray(raw?.hostIds) ? raw.hostIds.filter((id): id is string => typeof id === "string") : [],
      keepClaudeAiLogin: raw?.keepClaudeAiLogin !== false,
    };
  };
  const writeConfig = (config: StoredConfig) => bb.storage.kv.set(CONFIG_KEY, config);

  const proxy = createProxy({
    config: async (): Promise<ProxyConfig> => {
      const [stored, secrets] = await Promise.all([readConfig(), settings.get()]);
      return {
        enabled: stored.enabled,
        hubToken: secrets.hubToken ?? null,
        tokens: { primary: secrets.primaryToken || null, fallback: secrets.fallbackToken || null },
      };
    },
    loadState: async () => normalizeState(await bb.storage.kv.get(STATE_KEY)),
    saveState: (state) => bb.storage.kv.set(STATE_KEY, state),
    log: bb.log,
  });

  // The proxy. Routes match exactly (no wildcards), so list what Claude Code
  // sends through ANTHROPIC_BASE_URL. Auth is the hub token, checked in the handler.
  const handle = (context: { req: { raw: Request } }) => proxy.handle(context.req.raw);
  for (const [method, path] of [
    ["POST", "/v1/messages"],
    ["POST", "/v1/messages/count_tokens"],
    ["GET", "/v1/models"],
  ] as const) {
    bb.http.route(method, path, handle, { auth: "none" });
  }

  // Env for Claude Code threads: only allowlisted machines, only when both
  // accounts are configured. Everyone else gets [] and keeps their local login.
  bb.providers.experimental_contributeEnv("claude-code", async (context) => {
    const [stored, secrets] = await Promise.all([readConfig(), settings.get()]);
    return decideEnv(
      context.hostId,
      {
        enabled: stored.enabled,
        hostIds: stored.hostIds,
        hasPrimary: !!secrets.primaryToken,
        hasFallback: !!secrets.fallbackToken,
        hubToken: secrets.hubToken ?? null,
        keepClaudeAiLogin: stored.keepClaudeAiLogin,
      },
      proxyBasePath(bb.pluginId),
    );
  });

  const ok = (value: unknown, text: string, json: boolean) => ({
    exitCode: 0,
    stdout: json ? JSON.stringify(value) : text,
  });

  async function status() {
    const [stored, secrets, state] = await Promise.all([readConfig(), settings.get(), proxy.getState()]);
    const now = Date.now();
    const until = (name: AccountName) => (isHeld(state, name, now) ? new Date(state.heldUntil[name]).toISOString() : null);
    return {
      enabled: stored.enabled,
      hostIds: stored.hostIds,
      accounts: { primary: !!secrets.primaryToken, fallback: !!secrets.fallbackToken },
      active: pickAccount(state, now),
      heldUntil: { primary: until("primary"), fallback: until("fallback") },
      lastUsed: state.lastUsed,
      lastError: state.lastError
        ? { at: new Date(state.lastError.at).toISOString(), account: state.lastError.account, message: state.lastError.message }
        : null,
    };
  }

  async function validateHost(hostId: string): Promise<string> {
    let hosts;
    try {
      hosts = await bb.sdk.hosts.list();
    } catch (error) {
      bb.log.warn(`could not list machines to validate ${hostId}: ${error instanceof Error ? error.message : String(error)}`);
      return hostId; // cannot validate; accept as given
    }
    const match = hosts.find((h) => h.id === hostId) ?? hosts.find((h) => h.name === hostId);
    if (!match) {
      const known = hosts.map((h) => `${h.id} (${h.name})`).join(", ") || "none";
      throw new PluginCliError(`Unknown machine "${hostId}". Known machines: ${known}`, { code: "unknown_host" });
    }
    return match.id;
  }

  async function setToken(name: AccountName, token: string | null) {
    const key = name === "primary" ? "primaryToken" : "fallbackToken";
    await syncMirror(await settings.experimental_set({ [key]: token }));
    if (token !== null) await proxy.release(name); // a new token starts unheld
  }

  bb.cli.register(
    defineCli({
      name: "fallback",
      summary: "Fail Claude Code over to a second account on selected machines",
      commands: {
        status: cliCommand({
          summary: "Show whether routing is on, which account is active and any holds",
          options: { json: { type: "boolean", description: "Machine-readable output" } },
          async run({ options }) {
            const s = await status();
            const lines = [
              `enabled:   ${s.enabled}`,
              `hosts:     ${s.hostIds.join(", ") || "(none)"}`,
              `primary:   ${s.accounts.primary ? "configured" : "not set"}${s.heldUntil.primary ? `  HELD until ${s.heldUntil.primary}` : ""}`,
              `fallback:  ${s.accounts.fallback ? "configured" : "not set"}${s.heldUntil.fallback ? `  HELD until ${s.heldUntil.fallback}` : ""}`,
              `active:    ${s.active}`,
              `last used: ${s.lastUsed ?? "(none yet)"}`,
              `last error: ${s.lastError ? `${s.lastError.at} ${s.lastError.message}` : "(none)"}`,
            ];
            return ok(s, lines.join("\n"), options.json);
          },
        }),
        enable: cliCommand({
          summary: "Turn routing on (threads must be restarted to pick it up)",
          async run() {
            await writeConfig({ ...(await readConfig()), enabled: true });
            return { exitCode: 0, stdout: "Fallback routing enabled. Restart threads on selected machines to pick it up." };
          },
        }),
        disable: cliCommand({
          summary: "Turn routing off (threads must be restarted to go back to their local login)",
          async run() {
            await writeConfig({ ...(await readConfig()), enabled: false });
            return { exitCode: 0, stdout: "Fallback routing disabled. Restart threads to return to their local login." };
          },
        }),
        connectors: cliCommand({
          summary: "Keep the claude.ai login (and its connectors) on routed machines: on (default) or off",
          positionals: [{ name: "mode", description: "on or off" }],
          async run({ positionals }) {
            const mode = String(positionals.mode ?? "").toLowerCase();
            if (mode !== "on" && mode !== "off") throw new PluginCliError('Use "on" or "off"', { code: "bad_mode" });
            await writeConfig({ ...(await readConfig()), keepClaudeAiLogin: mode === "on" });
            return {
              exitCode: 0,
              stdout:
                mode === "on"
                  ? "Hub token now sent as a header; the claude.ai login and its connectors stay. Restart threads to pick it up."
                  : "Hub token now sent as ANTHROPIC_AUTH_TOKEN; claude.ai connectors are off on routed machines. Restart threads to pick it up.",
            };
          },
        }),
        "hosts list": cliCommand({
          summary: "List the machines that are routed through the fallback proxy",
          options: { json: { type: "boolean", description: "Machine-readable output" } },
          async run({ options }) {
            const { hostIds } = await readConfig();
            return ok(hostIds, hostIds.join("\n") || "No machines selected.", options.json);
          },
        }),
        "hosts add": cliCommand({
          summary: "Route a machine's Claude Code threads through the fallback proxy",
          positionals: [{ name: "hostId", description: "Machine id (see `bb host list`)", required: true }],
          async run({ positionals }) {
            const hostId = await validateHost(positionals.hostId);
            const config = await readConfig();
            if (!config.hostIds.includes(hostId)) await writeConfig({ ...config, hostIds: [...config.hostIds, hostId] });
            return { exitCode: 0, stdout: `Added ${hostId}. Restart its Claude Code threads to pick it up.` };
          },
        }),
        "hosts remove": cliCommand({
          summary: "Stop routing a machine (restart its threads to return to the local login)",
          positionals: [{ name: "hostId", description: "Machine id", required: true }],
          async run({ positionals }) {
            const config = await readConfig();
            await writeConfig({ ...config, hostIds: config.hostIds.filter((id) => id !== positionals.hostId) });
            return { exitCode: 0, stdout: `Removed ${positionals.hostId}.` };
          },
        }),
        "account set": cliCommand({
          summary: "Store a `claude setup-token` token for primary or fallback (read from stdin)",
          positionals: [{ name: "name", description: "primary or fallback", required: true }],
          options: { token: { type: "string", required: true, stdin: true, description: "Token; pass --token-stdin and pipe it in" } },
          async run({ positionals, options }) {
            const name = positionals.name;
            if (name !== "primary" && name !== "fallback") {
              throw new PluginCliError(`Account must be "primary" or "fallback", got "${name}"`, { code: "invalid_value" });
            }
            const token = options.token.trim();
            if (token === "" || /\s/u.test(token)) {
              throw new PluginCliError("Token is empty or contains whitespace", { code: "invalid_value" });
            }
            const otherToken = (await settings.get())[name === "primary" ? "fallbackToken" : "primaryToken"];
            if (otherToken && otherToken === token) {
              throw new PluginCliError("That token is already set on the other account; use a different Claude account", { code: "invalid_value" });
            }
            await setToken(name, token);
            return { exitCode: 0, stdout: `Stored ${name} token.` };
          },
        }),
        "account clear": cliCommand({
          summary: "Remove the stored token for primary or fallback",
          positionals: [{ name: "name", description: "primary or fallback", required: true }],
          async run({ positionals }) {
            const name = positionals.name;
            if (name !== "primary" && name !== "fallback") {
              throw new PluginCliError(`Account must be "primary" or "fallback", got "${name}"`, { code: "invalid_value" });
            }
            await setToken(name, null);
            return { exitCode: 0, stdout: `Cleared ${name} token. Routing stops for new threads until it is set again.` };
          },
        }),
        release: cliCommand({
          summary: "Clear a rate-limit hold by hand (default: both accounts)",
          positionals: [{ name: "name", description: "primary, fallback or all", required: false }],
          async run({ positionals }) {
            const name = positionals.name ?? "all";
            if (name !== "primary" && name !== "fallback" && name !== "all") {
              throw new PluginCliError(`Expected primary, fallback or all, got "${name}"`, { code: "invalid_value" });
            }
            await proxy.release(name);
            return { exitCode: 0, stdout: `Released hold on ${name}.` };
          },
        }),
      },
    }),
  );

  bb.log.info("loaded");
}
