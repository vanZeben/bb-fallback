// The env-contribution decision, kept pure. Hosts outside the allowlist get an
// empty list, which leaves their Claude Code threads on the local `claude` login.

export interface EnvConfig {
  enabled: boolean;
  hostIds: readonly string[];
  hasPrimary: boolean;
  hasFallback: boolean;
  hubToken: string | null;
  /** Send the hub token as a header and leave the claude.ai login in place, so claude.ai connectors keep loading. */
  keepClaudeAiLogin?: boolean;
}

export interface EnvEntry {
  name: string;
  value: string | { serverPath: string };
  reason: string;
}

export const HUB_HEADER = "x-fallback-hub";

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
    config.keepClaudeAiLogin === false
      ? {
          name: "ANTHROPIC_AUTH_TOKEN",
          value: config.hubToken,
          reason: "Fallback hub token; the real Claude tokens stay on the server",
        }
      : {
          // ANTHROPIC_AUTH_TOKEN counts as an auth source and makes Claude Code
          // switch off claude.ai connectors (Drive, Gmail, ElevenLabs...). A custom
          // header carries the hub token without replacing the claude.ai login.
          name: "ANTHROPIC_CUSTOM_HEADERS",
          value: `${HUB_HEADER}: ${config.hubToken}`,
          reason: "Fallback hub token as a header; keeps the claude.ai login so connectors load",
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
