import { existsSync, readFileSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, parse } from "node:path";
import { type Flow, type FlowFiles, flowSchema, type Project, projectSchema, tr } from "@command-center/contracts";
import { AppError } from "@command-center/core";
import type { GitRunner } from "../system/git-runner.ts";
import { pendingDeviceChecks, programPlan, stateBehind, stateSection, waitingSection } from "./notes.ts";

/** The owner's settings by vault name: the code folder when it is named differently, and the ready orders. The names are the owner's, so they live in the owner's files, never in this source. */
function ownerFile(file: string | undefined, problems: string[], effect: string): Record<string, unknown> {
  if (!file || !existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    problems.push(tr(`Plik ${file} nie jest poprawnym JSON-em, więc ${effect}.`, `The file ${file} is not valid JSON, so ${effect}.`));
    return {};
  }
}
/** The shared knowledge vault is not a project. */
const skipped = new Set(["Knowledge"]);
const squash = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const openMs = 8_000;
// macOS holds open() while it asks the owner about file access (a rebuilt app is asked again). A synchronous
// read would freeze the runtime until the host kills it, so reads are asynchronous and give up with the path.
export async function withDeadline<T>(path: string, work: Promise<T>, ms = openMs): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AppError("VALIDATION", tr(`macOS nie pozwala odczytać ${path}. Sprawdź, czy na ekranie nie czeka pytanie o dostęp do plików, albo przyznaj go w Ustawieniach systemowych → Prywatność → Pliki i foldery.`, `macOS does not allow reading ${path}. Check whether a question about file access is waiting on the screen, or grant access in System Settings → Privacy & Security → Files & Folders.`), { reason: "file_access" })), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
const read = async (path: string): Promise<string | null> => (existsSync(path) && statSync(path).size < 4_000_000 ? withDeadline(path, readFile(path, "utf8")) : null);
const folders = async (path: string) => (existsSync(path) ? (await withDeadline(path, readdir(path, { withFileTypes: true }))).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name) : []);

/** Where a vault keeps the notes about the whole project. */
const notesOf = (vault: string) => (existsSync(join(vault, "Ogólne")) ? join(vault, "Ogólne") : vault);

export class ProjectReader {
  readonly #git: GitRunner;
  readonly #vaults: string;
  readonly #code: string;
  readonly #aliases: string | undefined;
  readonly #jobs: string | undefined;
  constructor(git: GitRunner, roots: { vaults: string; code: string; aliases?: string; jobs?: string }) {
    this.#git = git;
    this.#vaults = roots.vaults;
    this.#code = roots.code;
    this.#aliases = roots.aliases;
    this.#jobs = roots.jobs;
  }

  async list(): Promise<Project[]> {
    const projects: Project[] = [];
    for (const name of await folders(this.#vaults)) {
      if (!skipped.has(name) && existsSync(join(this.#vaults, name, "Start.md"))) projects.push(await this.#one(name));
    }
    // Projects with a plan and code first, then by the latest commit.
    const latest = (p: Project) => Math.max(0, ...p.repos.map((r) => r.commits[0]?.at ?? 0));
    return projects.sort((a, b) => Number(Boolean(b.plan)) - Number(Boolean(a.plan)) || latest(b) - latest(a) || a.name.localeCompare(b.name));
  }

  async flows(name: string): Promise<FlowFiles> {
    if (!(await folders(this.#vaults)).includes(name)) throw new AppError("NOT_FOUND", "Project not found", { name });
    const folder = join(notesOf(join(this.#vaults, name)), "Przepływy");
    const files = existsSync(folder) ? (await withDeadline(folder, readdir(folder))).filter((f) => f.endsWith(".json") && !f.startsWith(".")) : [];
    const repos = files.length > 0 ? await this.#repos(name, []) : [];
    const flows = await Promise.all(files.map(async (file): Promise<FlowFiles["flows"][number]> => {
      const path = join(folder, file);
      const entry = { id: parse(file).name, savedAt: (await withDeadline(path, stat(path))).mtimeMs };
      try {
        const flow = flowSchema.parse(JSON.parse((await read(path)) ?? ""));
        return { ...entry, flow, problem: null, changed: await this.#changed(flow, repos) };
      } catch (error) {
        const issue = error instanceof Error && "issues" in error ? (error.issues as { path: PropertyKey[]; message: string }[])[0] : undefined;
        return { ...entry, flow: null, problem: issue ? `${issue.path.join(".")}: ${issue.message}` : error instanceof Error ? error.message : String(error), changed: null };
      }
    }));
    return { folder, flows: flows.sort((a, b) => (a.flow?.title ?? a.id).localeCompare(b.flow?.title ?? b.id, "pl")) };
  }

  /** Files the flow names that differ between the commit Claude read and today's, or that were never there; null when a repository or its commit is unknown. */
  async #changed(flow: Flow, repos: Project["repos"]): Promise<string[] | null> {
    const functions = flow.steps.flatMap((s) => s.functions);
    const changed: string[] = [];
    for (const name of new Set(functions.map((f) => f.repo))) {
      const path = repos.find((r) => r.name === name)?.path;
      const hash = flow.commits.find((c) => c.repo === name)?.hash;
      if (!path || !hash) return null;
      const files = [...new Set(functions.filter((f) => f.repo === name).map((f) => f.file))];
      try {
        const list = async (...args: string[]) => (await this.#git.run(path, ["--literal-pathspecs", ...args, "--", ...files], { timeoutMs: 10_000 })).stdout.split("\n");
        const differs = new Set(await list("diff", "--no-ext-diff", "--name-only", hash, "HEAD"));
        const there = new Set(await list("ls-tree", "-r", "--name-only", "HEAD"));
        changed.push(...files.filter((file) => differs.has(file) || !there.has(file)).map((file) => `${name}/${file}`));
      } catch {
        return null;
      }
    }
    return changed;
  }

  async #one(name: string): Promise<Project> {
    const vault = join(this.#vaults, name);
    const general = notesOf(vault);
    const problems: string[] = [];
    let plan: Project["plan"] = null;
    const program = await read(join(general, "Stan prac", "program.json"));
    if (program !== null) {
      const dir = join(general, "docs", "task-details");
      const texts = new Map<string, string>();
      for (const file of existsSync(dir) ? await withDeadline(dir, readdir(dir)) : []) {
        if (file.endsWith(".md")) texts.set(file.slice(0, -3), (await read(join(dir, file)))?.slice(0, 6_000) ?? "");
      }
      try {
        plan = programPlan(program, (id) => texts.get(id) || null);
      } catch (error) {
        problems.push(tr(`Nie udało się odczytać planu: ${error instanceof Error ? error.message : String(error)}`, `The plan could not be read: ${error instanceof Error ? error.message : String(error)}`));
      }
    }
    // The vault standard (ADR-092): the state is on the start page; a vault with the full layout keeps it in WORKING_STATE.md.
    let state: Project["state"] = null;
    let date = "";
    for (const file of [join(general, "WORKING_STATE.md"), join(vault, "Start.md")]) {
      const section = stateSection((await read(file)) ?? "");
      if (section) { state = { heading: section.heading, text: section.text, source: basename(file) }; date = section.date; break; }
    }
    const repos = await this.#repos(name, problems);
    // A plan file holds its own decisions; without one they are listed on the start page.
    const waiting = plan ? [] : waitingSection((await read(join(vault, "Start.md"))) ?? "");
    const code = Math.max(0, ...repos.map((r) => r.commits[0]?.at ?? 0));
    const notes = await this.#notesChanged(vault);
    const [latest, what] = code >= notes ? [code, tr("kod", "the code")] : [notes, tr("notatki sejfu", "the vault's notes")];
    if (!state) problems.push(tr("Start.md nie ma sekcji „Stan — RRRR-MM-DD”.", "Start.md has no “Stan — YYYY-MM-DD” section."));
    else if (date === "") problems.push(tr(`Sekcja „${state.heading}” nie ma daty w nagłówku.`, `The section “${state.heading}” has no date in its heading.`));
    else if (stateBehind(date, latest)) problems.push(tr(`Stan z ${date} jest starszy niż ${what}: ostatnia zmiana ${new Date(latest).toISOString().slice(0, 10)}.`, `The state from ${date} is older than ${what}: last change ${new Date(latest).toISOString().slice(0, 10)}.`));
    if (waiting === null) problems.push(tr("Start.md nie ma sekcji „Czeka na właściciela”.", "Start.md has no “Czeka na właściciela” section."));
    const jobs = projectSchema.shape.jobs.safeParse(ownerFile(this.#jobs, problems, tr("gotowe zlecenia projektów są pominięte", "the projects' ready orders are skipped"))[name] ?? []);
    if (!jobs.success) problems.push(tr(`Zlecenia projektu w pliku ${this.#jobs} mają zły kształt: każde potrzebuje pól title, about i prompt.`, `The project's orders in the file ${this.#jobs} have the wrong shape: each needs the fields title, about and prompt.`));
    return {
      name, vaultPath: vault, state, plan, problems, waiting: waiting ?? [], jobs: jobs.success ? jobs.data : [],
      deviceChecks: pendingDeviceChecks((await read(join(general, "Do sprawdzenia na urządzeniu.md"))) ?? ""),
      repos,
    };
  }

  /** When git last recorded a change of the vault's notes, leaving out the start page, the rules and the archive; 0 when git cannot say. */
  async #notesChanged(vault: string): Promise<number> {
    try {
      const { stdout } = await this.#git.run(vault, ["log", "-1", "--format=%ct", "--", ".", ":(exclude)Start.md", ":(exclude)AGENTS.md", ":(exclude)Archiwum"], { timeoutMs: 10_000 });
      return Number(stdout.trim()) * 1000 || 0;
    } catch {
      return 0;
    }
  }

  async #repos(name: string, problems: string[]): Promise<Project["repos"]> {
    const alias = ownerFile(this.#aliases, problems, tr("foldery z kodem są szukane po nazwie sejfu", "code folders are looked up by the vault's name"))[name];
    const wanted = squash(typeof alias === "string" ? alias : name);
    const folder = (await folders(this.#code)).find((f) => squash(f) === wanted);
    if (!folder) return [];
    const root = join(this.#code, folder);
    // A worktree has a `.git` file, not a folder, so it does not count as another repository.
    const isRepo = (path: string) => existsSync(join(path, ".git")) && statSync(join(path, ".git")).isDirectory();
    const paths = isRepo(root) ? [root] : (await folders(root)).map((f) => join(root, f)).filter(isRepo);
    const repos: Project["repos"] = [];
    for (const path of paths) {
      try {
        const out = async (...args: string[]) => (await this.#git.run(path, args, { timeoutMs: 10_000 })).stdout.trim();
        const [branch, status, log] = [await out("branch", "--show-current"), await out("status", "--porcelain"), await out("log", "-4", "--format=%h%x09%ct%x09%s").catch(() => "")]; // a branch without commits has no log
        const unpushed = await out("rev-list", "--count", "@{upstream}..HEAD").then(Number, () => null);
        repos.push({
          name: basename(path), path, branch: branch || tr("(odłączony HEAD)", "(detached HEAD)"), uncommitted: status === "" ? 0 : status.split("\n").length, unpushed,
          commits: log === "" ? [] : log.split("\n").map((line) => { const [hash, at, ...subject] = line.split("\t"); return { hash: hash!, at: Number(at) * 1000, subject: subject.join("\t") }; }),
        });
      } catch {
        problems.push(tr(`Git nie odpowiedział dla ${basename(path)}.`, `Git did not answer for ${basename(path)}.`));
      }
    }
    return repos;
  }
}
