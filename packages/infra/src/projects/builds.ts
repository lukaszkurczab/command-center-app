import { tr } from "@command-center/contracts";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectBuilds } from "@command-center/contracts";
import type { ChildProcesses } from "../process/child-processes.ts";

type Build = ProjectBuilds["builds"][number];
interface EasBuild { platform: string; status: string; buildProfile?: string | null; distribution?: string | null; appVersion?: string | null; appBuildVersion?: string | null; createdAt: string; expirationDate?: string | null }

/** Newest first in, so the first build of every platform and profile is the one that counts. */
export function latestBuilds(list: readonly EasBuild[]): Build[] {
  const latest = new Map<string, Build>();
  for (const b of list) {
    const key = `${b.platform} ${b.buildProfile}`;
    if (latest.has(key) || b.status === "CANCELED") continue;
    latest.set(key, {
      platform: b.platform === "IOS" ? "ios" : "android", profile: b.buildProfile ?? "", store: b.distribution === "STORE",
      version: [b.appVersion, b.appBuildVersion && `(${b.appBuildVersion})`].filter(Boolean).join(" "),
      status: b.status === "FINISHED" ? "ok" : b.status === "ERRORED" ? "failed" : "running",
      createdAt: Date.parse(b.createdAt), expiresAt: b.expirationDate ? Date.parse(b.expirationDate) : null,
    });
  }
  return [...latest.values()];
}

/**
 * The Expo project a repository builds, read as text: an app's config may refuse to load without its build environment.
 * shortcut: an id or slug the config computes is not found, move to `expo config` when a project needs it.
 */
export function expoProject(path: string): { id: string; slug: string } | null {
  for (const file of ["app.json", "app.config.js", "app.config.ts"]) {
    const text = existsSync(join(path, file)) ? readFileSync(join(path, file), "utf8") : "";
    const id = /projectId["']?\s*:\s*["']([0-9a-f-]{36})["']/.exec(text)?.[1];
    const slug = /\bslug["']?\s*:\s*["']([\w-]+)["']/.exec(text)?.[1];
    if (id && slug) return { id, slug };
  }
  return null;
}

/** Reads the builds with the owner's `eas` login. It only ever lists: a build costs money, so nothing here can start one. */
export class BuildsReader {
  readonly #children: ChildProcesses;
  constructor(children: ChildProcesses) {
    this.#children = children;
  }

  async read(paths: readonly string[]): Promise<ProjectBuilds> {
    const projects = new Map(paths.map(expoProject).filter((p) => p !== null).map((p) => [p.id, p]));
    if (projects.size === 0) return { problem: null, builds: [] };
    const command = ["/opt/homebrew/bin/eas", "/usr/local/bin/eas"].find((file) => existsSync(file));
    if (!command) return { problem: tr("Nie znalazłem programu eas.", "The eas program was not found."), builds: [] };
    try {
      const lists = await Promise.all([...projects.values()].map((p) => this.#list(command, p)));
      return { problem: null, builds: lists.flatMap(latestBuilds) };
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error), builds: [] };
    }
  }

  /** `eas` wants a project folder; a throwaway one with the id alone keeps it away from the repository. */
  async #list(command: string, { id, slug }: { id: string; slug: string }): Promise<EasBuild[]> {
    const cwd = mkdtempSync(join(tmpdir(), "cc-eas-"));
    try {
      writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", private: true }));
      writeFileSync(join(cwd, "app.json"), JSON.stringify({ expo: { name: slug, slug, extra: { eas: { projectId: id } } } }));
      return JSON.parse(await this.#run(command, cwd, ["build:list", "--json", "--non-interactive", "--limit", "30"])) as EasBuild[];
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  #run(command: string, cwd: string, args: string[]): Promise<string> {
    const env = { PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", HOME: homedir(), NO_COLOR: "1" };
    return new Promise((resolve, reject) => {
      const onStarted = (child: ChildProcess) => {
        const out: Buffer[] = [];
        const errors: Buffer[] = [];
        const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
        child.stdin?.end();
        child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
        child.stderr?.on("data", (chunk: Buffer) => errors.length < 20 && errors.push(chunk));
        child.once("close", (code) => {
          clearTimeout(timer);
          // The reason comes last, after a banner about a newer version.
          if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
          else reject(new Error(Buffer.concat(errors).toString("utf8").trim().slice(-200) || tr("eas nie odpowiedział.", "eas did not answer.")));
        });
      };
      this.#children.spawn({ label: "eas", command, args, cwd, env, onStarted }).catch(reject);
    });
  }
}
