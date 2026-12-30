// Puts the built app into /Applications and keeps the one it replaces, so a bad build can be undone:
//   pnpm install:app     build, install, mark the commit with a tag
//   pnpm rollback:app    swap back to the kept version (run again to swap forward)
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = resolve(import.meta.dirname, "..");
const built = join(root, "apps/desktop/src-tauri/target/release/bundle/macos/Command Center.app");
const installed = "/Applications/Command Center.app";
const support = join(homedir(), "Library/Application Support/dev.commandcenter.desktop");
// Outside /Applications: two apps with one identifier there confuse Spotlight and Launchpad.
const previous = join(support, "previous/Command Center.app");
const rollback = process.argv.includes("--rollback");
const force = process.argv.includes("--force");

const stop = (text: string): never => { console.error(text); process.exit(1); };
const copy = (from: string, to: string) => {
  rmSync(to, { recursive: true, force: true });
  execFileSync("/usr/bin/ditto", [from, to]); // keeps the signature and attributes, unlike cp -R
};
const running = () => spawnSync("/usr/bin/pgrep", ["-f", `${installed}/Contents/MacOS/`]).status === 0;

if (rollback ? !existsSync(previous) : !existsSync(built)) stop(rollback ? "Nie ma poprzedniej wersji do przywrócenia." : "Nie ma zbudowanej aplikacji. Uruchom: pnpm build:app");

// Quitting the app stops Claude mid-task, so it has to be the owner's choice.
const db = join(support, "data/command-center.db");
if (!force && existsSync(db)) {
  const store = new DatabaseSync(db, { readOnly: true });
  const { n } = store.prepare("select count(*) as n from agent_runs where status in ('starting', 'running', 'awaiting_approval')").get() as { n: number };
  store.close();
  if (n > 0) stop(`Claude pracuje teraz nad ${n} zadaniem/zadaniami. Poczekaj, zatrzymaj je albo dodaj --force.`);
}

if (running()) {
  spawnSync("/usr/bin/osascript", ["-e", 'tell application id "dev.commandcenter.desktop" to quit']);
  for (let i = 0; i < 40 && running(); i++) spawnSync("/bin/sleep", ["0.5"]);
  if (running()) stop("Aplikacja nie zamknęła się w 20 s. Zamknij ją i spróbuj ponownie.");
}

if (rollback) {
  const aside = `${previous}.swap`;
  if (existsSync(installed)) copy(installed, aside);
  copy(previous, installed);
  if (existsSync(aside)) { copy(aside, previous); rmSync(aside, { recursive: true, force: true }); }
  console.log("Przywrócona poprzednia wersja. Ta sama komenda zamieni je z powrotem.");
} else {
  if (existsSync(installed)) copy(installed, previous);
  copy(built, installed);
  const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  // The app reads this to show which commit it runs and how many wait on main.
  const commit = git("rev-parse", "HEAD").stdout.trim();
  if (commit) writeFileSync(join(support, "data/installed.json"), JSON.stringify({ commit, root }));
  // A tag on a dirty tree would point at code that is not what got installed.
  if (git("status", "--porcelain").stdout.trim() === "") {
    // Local time ("sv" formats as YYYY-MM-DD HH:MM): the owner reads the tag against their own clock.
    const tag = `installed-${new Date().toLocaleString("sv").slice(0, 16).replace(/[-:]/g, "").replace(" ", "-")}`;
    git("tag", "-f", tag);
    console.log(`Zainstalowane. Commit oznaczony: ${tag}`);
  } else console.log("Zainstalowane. Bez tagu: w repozytorium są niezapisane zmiany.");
}
// The install counts only once the app runs: it then lists on Today what to look at in this version.
spawnSync("/usr/bin/open", [installed]);
for (let i = 0; i < 20 && !running(); i++) spawnSync("/bin/sleep", ["0.5"]);
spawnSync("/bin/sleep", ["3"]); // a crash right after the start shows up here
if (!running()) stop(`Aplikacja nie działa po starcie.${rollback ? "" : " Cofnięcie: pnpm rollback:app"}`);
console.log("Aplikacja działa. Co sprawdzić na ekranie: Dziś → Do sprawdzenia przez Ciebie.");
