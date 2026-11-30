// The env-contribution decision, kept pure. Hosts outside the allowlist get an
// empty list, which leaves their Claude Code threads on the local `claude` login.

export interface EnvConfig {
  enabled: boolean;
  hostIds: readonly string[];
  hasPrimary: boolean;
  hasFallback: boolean;
  hubToken: string | null;
}

export interface EnvEntry {
  name: string;
  value: string | { serverPath: string };
  reason: string;
}

export function proxyBasePath(pluginId: string): string {
  return `/api/v1/plugins/${pluginId}/http`;
}

export function decideEnv(hostId: string, config: EnvConfig, basePath: string): EnvEntry[] {
  if (!config.enabled) return [];
  if (!config.hostIds.includes(hostId)) return [];
  if (!config.hasPrimary || !config.hasFallback || config.hubToken === null) return [];
  return [
    {
      name: "ANTHROPIC_BASE_URL",
      value: { serverPath: basePath },
      reason: "Routed through the Fallback proxy (selected machine)",
    },
    {
      name: "ANTHROPIC_AUTH_TOKEN",
      value: config.hubToken,
      reason: "Fallback hub token; the real Claude tokens stay on the server",
    },
    {
      name: "ENABLE_TOOL_SEARCH",
      value: "true",
      reason: "Claude Code turns tool search off behind a custom base URL; the proxy forwards tool_reference blocks",
    },
    {
      name: "_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL",
      value: "1",
      reason: "Keep the native Opus context window behind the proxy",
    },
  ];
}
