// A durable copy of the plugin's secrets outside bb's plugin data directory.
// bb drops a plugin's secrets on `bb plugin remove` (and some reinstall paths),
// so tokens set once would otherwise need re-entering after every update.
// The file is 0600 in a 0700 directory, same protection as bb's own secrets.
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface Secrets {
  primaryToken?: string | null;
  fallbackToken?: string | null;
  hubToken?: string | null;
}

const KEYS = ["primaryToken", "fallbackToken", "hubToken"] as const;

export function mirrorPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.BB_FALLBACK_SECRETS_FILE || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "bb-fallback", "secrets.json");
}

export async function readMirror(path: string): Promise<Secrets> {
  try {
    const raw = JSON.parse(await readFile(path, "utf8"));
    const out: Secrets = {};
    for (const k of KEYS) if (typeof raw?.[k] === "string" && raw[k]) out[k] = raw[k];
    return out;
  } catch {
    return {};
  }
}

export async function writeMirror(path: string, secrets: Secrets): Promise<void> {
  const clean: Record<string, string> = {};
  for (const k of KEYS) if (secrets[k]) clean[k] = secrets[k] as string;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(clean), { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, path);
}

/** Fields bb lost that the mirror still has. */
export function missingFromSettings(settings: Secrets, mirror: Secrets): Secrets {
  const patch: Secrets = {};
  for (const k of KEYS) if (!settings[k] && mirror[k]) patch[k] = mirror[k];
  return patch;
}
