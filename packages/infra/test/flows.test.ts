import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Flow } from "@command-center/contracts";
import { AppError } from "@command-center/core";
import type { GitRunner } from "../src/system/git-runner.ts";
import { ProjectReader } from "../src/projects/reader.ts";
import { tempDir } from "./helpers.ts";

test("flows are read from the vault, broken ones say why, and code changed since is named", async (t) => {
  const root = tempDir(t);
  const [vaults, code] = [join(root, "vaults"), join(root, "code")];
  const repo = join(code, "App", "web");
  const folder = join(vaults, "App", "Ogólne", "Przepływy");
  mkdirSync(folder, { recursive: true });
  mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const commit = (file: string, text: string) => { writeFileSync(join(repo, file), text); git(repo, ["add", "."]); git(repo, ["commit", "-qm", file]); };
  git(repo, ["init", "-qb", "main"]);
  commit("login.ts", "1");
  commit("form.ts", "1");
  const hash = git(repo, ["rev-parse", "HEAD"]).trim();
  commit("login.ts", "2");

  const step = (id: string, file: string): Flow["steps"][number] => ({ id, lane: "frontend", name: id, what: "x", functions: [{ name: "f", repo: "web", file, does: "x" }], risks: [] });
  const flow: Flow = { title: "Logowanie", summary: "x", commits: [{ repo: "web", hash }], steps: [step("a", "login.ts"), step("b", "form.ts"), step("c", "invented.ts")], links: [{ from: "a", to: "b", data: "hasło", when: null }] };
  const save = (name: string, content: unknown) => writeFileSync(join(folder, `${name}.json`), typeof content === "string" ? content : JSON.stringify(content));
  save("a-logowanie", flow);
  save("b-nieznany-commit", { ...flow, title: "B", commits: [{ repo: "web", hash: "0000000" }] });
  save("c-poza-repo", { ...flow, title: "C", steps: [step("a", "../../secret")], links: [] });
  save("d-zerwany", { ...flow, links: [{ from: "a", to: "brak", data: "x", when: null }] });
  save("e-smieci", "{");

  const runner = { run: async (cwd: string, args: readonly string[]) => ({ stdout: git(cwd, args), truncated: false }) } as unknown as GitRunner;
  const reader = new ProjectReader(runner, { vaults, code });
  const found = await reader.flows("App");
  assert.equal(found.folder, folder);
  const by = new Map(found.flows.map((f) => [f.id, f]));
  assert.deepEqual(by.get("a-logowanie")!.changed, ["web/login.ts", "web/invented.ts"]);
  assert.equal(by.get("b-nieznany-commit")!.changed, null);
  assert.equal(by.get("c-poza-repo")!.changed, null);
  assert.match(by.get("d-zerwany")!.problem!, /links\.0: no such step: a → brak/);
  assert.equal(by.get("e-smieci")!.flow, null);
  await assert.rejects(reader.flows("../App"), (error) => error instanceof AppError && error.code === "NOT_FOUND");
});

test("a vault finds its code under another folder name only through the owner's file", async (t) => {
  const root = tempDir(t);
  const [vaults, code, aliases, jobs] = [join(root, "vaults"), join(root, "code"), join(root, "project-folders.json"), join(root, "project-jobs.json")];
  mkdirSync(join(vaults, "Ogród"), { recursive: true });
  writeFileSync(join(vaults, "Ogród", "Start.md"), "# Ogród");
  mkdirSync(join(code, "GardenPlanner"), { recursive: true });
  for (const args of [["init", "-qb", "main"], ["-c", "user.name=t", "-c", "user.email=t@localhost", "commit", "-qm", "first", "--allow-empty"]]) execFileSync("git", args, { cwd: join(code, "GardenPlanner") });
  const runner = { run: async (cwd: string, args: readonly string[]) => ({ stdout: execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }), truncated: false }) } as unknown as GitRunner;
  const reader = new ProjectReader(runner, { vaults, code, aliases, jobs });
  const repos = async () => (await reader.list())[0]!.repos.map((r) => r.name);

  assert.deepEqual(await repos(), []);
  writeFileSync(aliases, JSON.stringify({ Ogród: "GardenPlanner" }));
  assert.deepEqual(await repos(), ["GardenPlanner"]);
  writeFileSync(aliases, "{");
  assert.match((await reader.list())[0]!.problems.join(), /project-folders\.json nie jest poprawnym JSON-em/);

  // Ready orders come from the owner's file too; a wrong shape is reported and gives none.
  const order = { title: "Przegląd", about: "Co robi", prompt: "Zrób przegląd." };
  writeFileSync(jobs, JSON.stringify({ Ogród: [order] }));
  assert.deepEqual((await reader.list())[0]!.jobs, [order]);
  writeFileSync(jobs, JSON.stringify({ Ogród: [{ title: "bez polecenia" }] }));
  const broken = (await reader.list())[0]!;
  assert.deepEqual([broken.jobs, /mają zły kształt/.test(broken.problems.join())], [[], true]);
});
