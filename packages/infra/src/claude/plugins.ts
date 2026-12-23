import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface InstalledPlugin { key: string; name: string; description: string; path: string }

const read = (path: string): any => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});
const folders = (path: string) => (existsSync(path) ? readdirSync(path) : []);
const skillsOf = (path: string) => folders(join(path, "skills")).filter((name) => existsSync(join(path, "skills", name, "SKILL.md")));

function describe(path: string, source: string, fallback: string): InstalledPlugin {
  const manifest = read(join(path, ".claude-plugin", "plugin.json"));
  const name = String(manifest.name ?? fallback);
  // The manifest often says little; the names of its skills say what it can actually do.
  const skills = skillsOf(path);
  const description = [skills.length > 0 ? `Skills: ${skills.join(", ")}.` : "", String(manifest.description ?? "")].filter(Boolean).join(" ");
  return { key: `${name}@${source}`, name, description, path };
}

/** A source that is missing or broken must not stop the work, nor hide the other source. */
function safely(list: () => InstalledPlugin[]): InstalledPlugin[] {
  try {
    return list();
  } catch {
    return [];
  }
}

const fromTerminal = (claudeHome: string) => {
  const enabled = read(join(claudeHome, "settings.json")).enabledPlugins ?? {};
  const installed = read(join(claudeHome, "plugins", "installed_plugins.json")).plugins ?? {};
  return Object.entries(installed).flatMap(([key, value]) => {
    const path = (Array.isArray(value) ? value[0] : (value as { installPath?: string }))?.installPath;
    if (enabled[key] !== true || typeof path !== "string" || !existsSync(path)) return [];
    return [{ ...describe(path, "", key.split("@")[0]!), key }];
  });
};

/**
 * What the Claude desktop app downloaded for its own sessions. The layout is the app's private one: when it changes, only
 * these plugins are gone. One with nothing but connectors is left out: a run gets only those of the owner's account (ADR-079).
 */
const fromDesktopApp = (appHome: string) => {
  const sessions = join(appHome, "local-agent-mode-sessions");
  const stores = folders(sessions).flatMap((a) => folders(join(sessions, a)).map((b) => join(sessions, a, b, "rpm")))
    .filter((path) => existsSync(join(path, "manifest.json")))
    .map((path) => ({ path, manifest: read(join(path, "manifest.json")) }));
  const newest = stores.sort((a, b) => Number(new Date(b.manifest.lastUpdated ?? 0)) - Number(new Date(a.manifest.lastUpdated ?? 0)))[0];
  return ((newest?.manifest.plugins ?? []) as { id?: unknown; displayName?: unknown }[]).flatMap(({ id, displayName }) => {
    if (typeof id !== "string" || !/^[\w-]+$/.test(id)) return [];
    const path = join(newest!.path, id);
    return skillsOf(path).length + folders(join(path, "commands")).length > 0 ? [describe(path, "claude-app", String(displayName ?? id))] : [];
  });
};

/**
 * The plugins the owner has enabled in Claude Code and in the Claude app, so a run can get the ones its task needs and no
 * others. One found in both is taken from Claude Code. Their hooks run as in the owner's own sessions, outside the app's policy.
 */
export function installedPlugins(claudeHome: string, appHome: string): InstalledPlugin[] {
  const terminal = safely(() => fromTerminal(claudeHome));
  return [...terminal, ...safely(() => fromDesktopApp(appHome)).filter((p) => !terminal.some((t) => t.name === p.name))];
}
