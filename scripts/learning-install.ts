// Publishes the tasks of content/learning (ADR-067): checks each one, then copies the problem and hints into the
// vault and the tests and reference solution into the app's data folder. Nothing that exists in the vault is replaced.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { runSuite, type Suite } from "../packages/infra/src/learning/sandbox.ts";

const content = resolve(import.meta.dirname, "../content/learning");
const vault = join(process.env["COMMAND_CENTER_VAULTS"] ?? join(homedir(), "Desktop", "Vaults"), "Knowledge", "Learning", "Algorithms-JS");
const data = join(process.env["COMMAND_CENTER_DATA_DIR"] ?? join(homedir(), "Library/Application Support/dev.commandcenter.desktop"), "data", "learning");
const check = process.argv.includes("--check");

/** A solution file as the editor would hold it. */
const source = (path: string) => readFileSync(path, "utf8").replace(/^export /gm, "");

let failed = 0;
for (const id of readdirSync(content).filter((d) => !d.startsWith(".")).sort()) {
  const folder = join(content, id);
  const suite = JSON.parse(readFileSync(join(folder, "tests.json"), "utf8")) as Suite;
  const problems: string[] = [];
  if ((await runSuite(source(join(folder, "reference.mjs")), suite)).outcome !== "passed") problems.push("rozwiązanie referencyjne nie przechodzi");
  const mutants = existsSync(join(folder, "mutants")) ? readdirSync(join(folder, "mutants")) : [];
  if (mutants.length === 0) problems.push("brak błędnych rozwiązań do sprawdzenia testów");
  for (const mutant of mutants) {
    if ((await runSuite(source(join(folder, "mutants", mutant)), suite)).outcome === "passed") problems.push(`testy nie wykrywają mutants/${mutant}`);
  }
  if (problems.length > 0) { failed += 1; console.log(`${id}: ${problems.join("; ")}`); continue; }
  if (check) { console.log(`${id}: w porządku`); continue; }
  const inVault = join(vault, "Tasks", id);
  const inData = join(data, "tasks", id);
  mkdirSync(inVault, { recursive: true });
  mkdirSync(inData, { recursive: true, mode: 0o700 });
  for (const file of ["Problem.md", "Hints.md"]) if (!existsSync(join(inVault, file))) copyFileSync(join(folder, file), join(inVault, file));
  for (const file of ["tests.json", "reference.mjs"]) copyFileSync(join(folder, file), join(inData, file));
  console.log(`${id}: opublikowane`);
}
process.exit(failed === 0 ? 0 : 1);
