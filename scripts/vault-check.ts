// Lists what the vault standard asks for and a project vault lacks, exactly as the app reads it. Read-only.
// Usage: pnpm check:vaults, or node scripts/vault-check.ts from any folder (exit 1 when anything is listed)
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { type GitRunner, ProjectReader } from "../packages/infra/src/index.ts";

const vaults = process.env.COMMAND_CENTER_VAULTS ?? join(homedir(), "Desktop", "Vaults");
const run = promisify(execFile);
// The reader only calls `run`; the app's own runner needs the app's database to track child processes.
const git = { run: async (cwd: string, args: readonly string[]) => ({ stdout: (await run("git", [...args], { cwd, maxBuffer: 64_000_000 })).stdout, truncated: false }) } as unknown as GitRunner;
const data = join(homedir(), "Library", "Application Support", "dev.commandcenter.desktop", "data");
const projects = await new ProjectReader(git, {
  vaults,
  code: process.env.COMMAND_CENTER_PROJECTS ?? join(homedir(), "Desktop", "Projects"),
  aliases: join(data, "project-folders.json"),
  jobs: join(data, "project-jobs.json"),
}).list();

const lines = projects.flatMap((p) => p.problems.map((problem) => `${p.name}: ${problem}`));
// A folder without a start page is not a project for the app, so the reader never sees it.
for (const entry of readdirSync(vaults, { withFileTypes: true })) {
  // An empty folder is a leftover, not a vault.
  if (!entry.isDirectory() || entry.name.startsWith(".") || readdirSync(join(vaults, entry.name)).every((f) => f.startsWith("."))) continue;
  for (const file of ["Start.md", "AGENTS.md"]) if (!existsSync(join(vaults, entry.name, file))) lines.push(`${entry.name}: folder nie ma ${file}.`);
}
console.log(lines.length === 0 ? `Sejfy zgodne ze standardem: ${projects.length} z ${projects.length}.` : lines.join("\n"));
process.exitCode = lines.length === 0 ? 0 : 1;
