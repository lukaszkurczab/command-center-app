import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { type ApprovalMode, mockupsFolder, tr } from "@command-center/contracts";
import type { ConnectorTool, PolicyOutcome, ToolCall } from "@command-center/core";
import { paidOrLive, shellRules } from "./rules.ts";
import { splitLine } from "./shell-words.ts";

const readTools = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead"]);
const writeTools = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/** No side effects outside the conversation. */
// A skill only loads instructions; whatever it then does goes through this policy like any other call.
const harmless = new Set(["Skill", "TodoWrite", "BashOutput", "TaskOutput", "TaskStop", "KillShell", "KillBash", "Task", "Agent", "ExitPlanMode", "EnterPlanMode", "ToolSearch"]);
/** Schedules, remote triggers and worktree switching change things outside this run. */
const forbidden = new Set(["CronCreate", "CronDelete", "CronList", "RemoteTrigger", "EnterWorktree", "ExitWorktree", "AskUserQuestion", "PushNotification"]);
const pathKeys = ["file_path", "path", "notebook_path"] as const;

export const progressTool = "mcp__command_center__report_progress";
export const browserTool = "mcp__command_center__browser";
export const iosTool = "mcp__command_center__ios_simulator";
export const resultTool = "mcp__command_center__show_result";
export const othersTool = "mcp__command_center__other_tasks";
export const taskTool = "mcp__command_center__start_task";
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The real path of a file named relative to the worktree, or null when it leads outside it (symlinks followed). */
export function resolveInside(worktreePath: string, path: string): string | null {
  const root = realpathSync(worktreePath);
  const target = real(isAbsolute(path) ? path : join(root, path));
  return target === root || target.startsWith(root + sep) ? target : null;
}

/** Names Claude Code is told not to offer at all (belt and braces with the policy). */
export const disallowedTools = [...forbidden];

const criticalBash = [/\bsudo\b/, /\bmkfs\b/, /\bdd\s+if=/, /\brm\s+(-\w*\s+)*-\w*[rf]\w*\s+(\/|~|\$HOME)(\s|$)/, /\bgit\s+push\b.*(--force|-f\b)/, /\|\s*(ba|z)?sh\b/];
const highBash = [/\bgit\s+push\b/, /\bcurl\b/, /\bwget\b/, /\bssh\b/, /\bscp\b/, /\brsync\b/, /\brm\s/, /\bchmod\b/, /\bchown\b/, /\bnpm\s+publish\b/, /\bbrew\b/, /\bgh\b/, /\bgit\s+(reset\s+--hard|clean|checkout\s+--)/];

/**
 * Decides what a tool call may do before it runs (blueprint 9.3): Claude may read and write inside its worktree,
 * everything else needs a person or is refused. Hooks call this for every call, so a project's own allow
 * rules cannot widen it. In `trusted` mode (ADR-029) the owner has chosen to be asked only about a short list of risky things.
 *
 * A project run also has the vault: reading it is free, writing it asks (it is not a copy), except in trusted mode.
 */
export function createPolicy(
  worktreePath: string, mode: ApprovalMode = "careful", vaultPath?: string, allowed: () => ReadonlySet<string> = () => new Set(),
  rerunCi = false, // the order asks for CI, so starting it again needs no second yes
  connectors: ReadonlyMap<string, ConnectorTool> = new Map(),
  folders: readonly string[] = [], // the owner's own project folders: read, and written only where `writable` says
  writable: readonly string[] = [], // folders the owner opened for writing; they count only inside `folders`
): (call: ToolCall) => PolicyOutcome {
  const root = realpathSync(worktreePath);
  const vault = vaultPath ? realpathSync(vaultPath) : null;
  const inVault = (path: string) => vault !== null && (path === vault || path.startsWith(vault + sep));
  const inside = (path: string) => path === root || path.startsWith(root + sep);

  // Where Claude Code keeps this run's own transcript and long tool results: the agent reads back its own output.
  const session = join(homedir(), ".claude", "projects", root.replace(/[^a-zA-Z0-9]/g, "-"));

  const ownOutput = (path: string) => path.startsWith(session + sep);
  const project = folders.filter((f) => existsSync(f)).map((f) => realpathSync(f));
  const inProject = (path: string) => project.some((f) => path === f || path.startsWith(f + sep));
  const opened = writable.map((f) => real(f.replace(/^~(?=\/)/, homedir()))).filter(inProject);
  // No Git there, so nothing brings a file back: writing and copying in pass, removing and moving go the usual way.
  const inWritable = (path: string) => opened.some((f) => path.startsWith(f + sep)) && !isSensitive(root, path);
  /** The owner once answered "always" to reading this folder. */
  const granted = (path: string) => !secretPlaces.test(path) && [...allowed()].some((key) => key.startsWith(readRule) && (path === key.slice(readRule.length) || path.startsWith(key.slice(readRule.length) + sep)));
  const open = (path: string) => inside(path) || inVault(path) || inProject(path) || ownOutput(path) || granted(path);
  const places = [root, ...(vault ? [vault] : []), ...project].join(", ");
  const lost = (path: string): PolicyOutcome => ({
    decision: "deny", risk: "high", description: tr(`Poza folderami tej pracy: ${path}`, `Outside this task's folders: ${path}`), resources: [path],
    reason: `${path} is outside the folders of this run. Allowed: ${places}. Do not search the whole disk or the home folder; name one existing folder or file and the app itself asks the owner to open it. If you do not know where it is, ask for its full path; a plain "yes" in chat opens nothing.`,
  });
  /** A folder this run was not given: one card for the owner, whose "always" opens it for every later run. Refused only when there is no such place, or it is the whole home folder or a disk. */
  const beyond = (paths: string[], description: string): PolicyOutcome => {
    const folders = paths.map((path) => ({ path, folder: folderToOpen(path) }));
    const none = folders.find((f) => f.folder === null);
    if (none) return lost(none.path);
    const rules = [...new Set(folders.map((f) => f.folder!))].map((folder) => ({ key: readRule + folder, label: tr(`odczyt ${folder.replace(real(homedir()), "~")}`, `reading ${folder.replace(real(homedir()), "~")}`) }));
    const lasting = !paths.some((path) => secretPlaces.test(path)) && rules.every((r) => r.key.length <= 300 && r.label.length <= 300);
    return { decision: "ask", risk: "medium", description: `Poza folderami tej pracy: ${description}`, reason: "folder", resources: paths, ...(lasting ? { rules } : {}) };
  };
  const shellKind = (command: string) => classifyShell(command, root, /\b(rm|mv)\b/.test(command) ? inside : (path) => inside(path) || inWritable(path), (path) => inside(path) || ownOutput(path));

  /** What "always" would cover; empty for anything that is asked about every time. */
  const rulesFor = (toolName: string, input: Record<string, unknown>, asked: PolicyOutcome): NonNullable<PolicyOutcome["rules"]> => {
    if (asked.risk === "critical") return [];
    if (asked.reason === "shell" || asked.reason === "trusted stop") return shellRules(String(input["command"] ?? ""), (part) => shellKind(part) !== null);
    if (asked.reason === "vault") return [{ key: `vault:${vault}`, label: tr(`zapis w sejfie ${basename(vault!)}`, `writing in the ${basename(vault!)} vault`) }];
    if (asked.reason !== "network") return [];
    if (toolName === "WebSearch") return [{ key: "web:search", label: tr("wyszukiwanie w sieci", "web search") }];
    const host = URL.parse(String(input["url"] ?? ""))?.host;
    return host ? [{ key: `web:${host}`, label: tr(`strony z ${host}`, `pages from ${host}`) }] : [];
  };

  const decide = ({ toolName, input }: ToolCall, mode: "careful" | "trusted"): PolicyOutcome => {
    const outcome = (
      decision: PolicyOutcome["decision"], risk: PolicyOutcome["risk"], description: string, reason: string, resources: string[] = [],
    ): PolicyOutcome => ({ decision, risk, description, reason, resources });

    // Looking at UI (ADR-053): this Mac and the run's own files freely, any other address like every other network call.
    if (toolName === browserTool || toolName === iosTool) {
      const opening = input["action"] === "open" || input["action"] === "open_url";
      if (!opening) return outcome("allow", "low", tr("Podgląd ekranu", "Screen preview"), "looks at a screen");
      const url = URL.parse(String(input["url"] ?? ""));
      if (!url) return outcome("deny", "high", tr("Zły adres", "Invalid address"), "Give a full URL");
      if (url.protocol === "file:") {
        return toolName === browserTool && resolveInside(root, decodeURIComponent(url.pathname))
          ? outcome("allow", "low", tr("Podgląd pliku z kopii", "Preview of a file from the working copy"), "file of the worktree")
          : outcome("deny", "high", tr(`Plik spoza kopii: ${url.pathname}`, `File outside the working copy: ${url.pathname}`), "Only files inside the run's worktree can be opened");
      }
      const web = url.protocol === "http:" || url.protocol === "https:";
      // A deep link stays on the simulator; a `data:` or `javascript:` address is not a page of this work.
      if (!web) return toolName === iosTool ? outcome("allow", "low", tr("Link w symulatorze", "Link in the simulator"), "deep link") : outcome("deny", "high", tr(`Adres ${url.protocol}`, `${url.protocol} address`), "Only http, https and file addresses");
      if (localHosts.has(url.hostname) || mode === "trusted") return outcome("allow", "low", tr(`Podgląd ${url.host}`, `Preview of ${url.host}`), "screen of a page");
      return outcome("ask", "medium", tr(`Pobranie strony: ${url.href.slice(0, 200)}`, `Fetch a page: ${url.href.slice(0, 200)}`), "network", [url.href.slice(0, 200)]);
    }
    if (toolName === progressTool) return outcome("allow", "low", tr("Postęp zadania", "Task progress"), "writes only the step list of this run");
    if (toolName === othersTool) return outcome("allow", "low", tr("Co robią inne zadania", "What the other tasks are doing"), "reads what the app knows");
    // Showing a file to the owner reads it: the same places as Read, and the same card for a folder this run was not given.
    if (toolName === resultTool) {
      const path = real(isAbsolute(String(input["path"])) ? String(input["path"]) : join(root, String(input["path"])));
      if (open(path)) return outcome("allow", "low", tr(`Wynik dla właściciela: ${basename(path)}`, `Result for the owner: ${basename(path)}`), "shows a file of this run", [path]);
      return ownersData(path) ? beyond([path], `show_result ${path}`) : outcome("deny", "high", `show_result: ${path}`, `Path is outside the run's worktree: ${path}`, [path]);
    }
    // Another task spends the owner's limit; in trusted mode they chose not to be asked about work inside their projects.
    if (toolName === taskTool) {
      const title = String(input["title"] ?? "").slice(0, 120);
      return outcome(mode === "trusted" ? "allow" : "ask", "medium", tr(`Nowe zadanie: ${title}`, `New task: ${title}`), "starts another task");
    }
    const connected = connectors.get(toolName);
    if (connected) {
      const what = `${connected.connector}: ${connected.tool}`;
      // ADR-079: what changes something outside this Mac is asked about every time, in every mode; `rulesFor` offers no "always".
      return connected.readOnly && mode === "trusted" ? outcome("allow", "low", tr(`Odczyt przez łącznik ${what}`, `Read through the ${what} connector`), "read-only connector tool")
        : outcome("ask", connected.readOnly ? "medium" : "high", tr(`Łącznik ${what}`, `${what} connector`), "connector");
    }
    if (toolName.startsWith("mcp__")) return outcome("deny", "high", tr(`Narzędzie zewnętrzne ${toolName}`, `External tool ${toolName}`), "This connector was not given to this run");
    if (forbidden.has(toolName)) return outcome("deny", "high", toolName, `${toolName} changes things outside this run`);
    if (harmless.has(toolName)) return outcome("allow", "low", toolName, "no side effects");

    if (readTools.has(toolName)) {
      const requested = pathKeys.map((key) => input[key]).filter((v): v is string => typeof v === "string");
      const paths = requested.map((p) => real(isAbsolute(p) ? p : join(root, p)));
      if (paths.length > 0 && paths.every(ownOutput)) return outcome("allow", "low", tr(`${toolName}: własne wyniki tej pracy`, `${toolName}: this task's own output`), "own session", paths);
    }

    if (mode === "trusted") {
      const trusted = trustedOutcome(toolName, input, root, inside, outcome, rerunCi);
      if (trusted) return trusted;
    }

    if (readTools.has(toolName) || writeTools.has(toolName)) {
      const requested = pathKeys.map((key) => input[key]).filter((v): v is string => typeof v === "string");
      const paths = requested.map((p) => real(isAbsolute(p) ? p : join(root, p)));
      const outside = paths.find((p) => !inside(p) && !inVault(p) && !(readTools.has(toolName) ? inProject(p) || granted(p) : inWritable(p)));
      if (outside && readTools.has(toolName) && paths.every((p) => open(p) || ownersData(p))) return beyond(paths.filter((p) => !open(p)), `${toolName} ${outside}`);
      if (outside) return outcome("deny", "high", `${toolName}: ${outside}`, `Path is outside the run's worktree: ${outside}`, paths);
      if (writeTools.has(toolName)) {
        const sensitive = paths.find((p) => isSensitive(root, p));
        if (sensitive) return outcome("ask", "high", tr(`Zmiana pliku konfiguracji agenta lub gita: ${sensitive.startsWith(root + sep) ? sensitive.slice(root.length + 1) : sensitive}`, `Change to an agent or git configuration file: ${sensitive.startsWith(root + sep) ? sensitive.slice(root.length + 1) : sensitive}`), "configuration", paths);
        const note = paths.find(inVault);
        if (note && mode !== "trusted") return outcome("ask", "medium", tr(`Zapis w sejfie: ${note.slice(vault!.length + 1)}`, `Write in the vault: ${note.slice(vault!.length + 1)}`), "vault", paths);
        return outcome("allow", "low", tr(`${toolName} w worktree`, `${toolName} in the worktree`), "write inside the worktree", paths);
      }
      return outcome("allow", "low", tr(`${toolName} w worktree`, `${toolName} in the worktree`), "read inside the worktree", paths);
    }

    if (toolName === "Bash") {
      const command = typeof input["command"] === "string" ? input["command"] : "";
      // ADR-028: a few commands that only read, spelled in the plainest way, need no answer from a person.
      const kind = shellKind(command);
      if (kind === "read") return outcome("allow", "low", tr(`Odczyt w terminalu: ${command.trim()}`, `Read in the terminal: ${command.trim()}`), "read-only command", [`cwd: ${root}`]);
      // ADR-028: changing or removing files inside the worktree is what the run is for, and git keeps the tracked ones.
      if (kind === "write") return outcome("allow", "medium", tr(`Zmiana plików w worktree: ${command.trim()}`, `File change in the worktree: ${command.trim()}`), "file command inside the worktree", [`cwd: ${root}`]);
      if (rerunCi && splitLine(command.trim())?.every((stages) => stages.every((words, i) => isCiRerun(words) || readsOnly(words, root, inside, i > 0)))) {
        return outcome("allow", "medium", tr(`Ponowne uruchomienie CI: ${command.trim()}`, `CI rerun: ${command.trim()}`), "ordered by the owner", [`cwd: ${root}`]);
      }
      const risk = criticalBash.some((r) => r.test(command)) ? "critical" : highBash.some((r) => r.test(command)) ? "high" : "medium";
      const shown = command.length > 300 ? `${command.slice(0, 300)}…` : command;
      return outcome("ask", risk, tr(`Polecenie w terminalu: ${shown}`, `Terminal command: ${shown}`), "shell", [`cwd: ${root}`]);
    }
    if (toolName === "WebFetch" || toolName === "WebSearch") {
      const target = String(input["url"] ?? input["query"] ?? "");
      return outcome("ask", "medium", `${toolName === "WebFetch" ? tr("Pobranie strony", "Fetch a page") : tr("Wyszukiwanie w sieci", "Web search")}: ${target.slice(0, 200)}`, "network", [target.slice(0, 200)]);
    }
    return outcome("ask", "medium", tr(`Narzędzie ${toolName}`, `Tool ${toolName}`), "unknown tool");
  };

  /**
   * ADR-073: most passes, only a short list is asked about here (push, publish, critical commands, agent configuration,
   * secrets). Everything else that would be a question, deleting outside the worktree included, goes to Claude Code's
   * classifier. Refusals stay refusals.
   */
  const auto = (call: ToolCall): PolicyOutcome => {
    if (readTools.has(call.toolName) || connectors.has(call.toolName)) return decide(call, "trusted"); // reads anywhere, secrets still asked about
    if (call.toolName === resultTool || call.toolName === taskTool) return decide(call, "trusted"); // the app's own tools: nothing for the classifier to judge
    const base = decide(call, "careful");
    if (call.toolName === "Bash") {
      const command = typeof call.input["command"] === "string" ? call.input["command"] : "";
      const stop = autoStops.find(([pattern]) => pattern.test(command));
      if (stop) return { ...base, decision: "ask", risk: stop[1], reason: "trusted stop" };
    }
    if (base.decision !== "ask" || base.reason === "configuration") return base;
    if (base.reason === "vault") return { ...base, decision: "allow" };
    return { ...base, decision: "defer" };
  };

  return (call) => {
    const asked = mode === "auto" ? auto(call) : decide(call, mode);
    // What would pass with no person looking must stay in the run's folders; a question still goes to the owner, who may say yes.
    if ((asked.decision === "allow" || asked.decision === "defer") && (call.toolName === "Bash" || readTools.has(call.toolName))) {
      const named = call.toolName === "Bash" ? pathsNamed(typeof call.input["command"] === "string" ? call.input["command"] : "", root)
        : pathKeys.map((key) => call.input[key]).filter((v): v is string => typeof v === "string").map((p) => real(isAbsolute(p) ? p : join(root, p)));
      const away = named.filter((p) => ownersData(p) && !open(p));
      if (away.length > 0) return beyond(away, call.toolName === "Bash" ? String(call.input["command"]).slice(0, 300) : `${call.toolName} ${away[0]}`);
    }
    if (asked.decision !== "ask" || asked.reason === "folder") return asked;
    const rules = rulesFor(call.toolName, call.input, asked);
    if (rules.length === 0) return asked;
    const known = allowed();
    return rules.every((r) => known.has(r.key)) ? { ...asked, decision: "allow", reason: "allowed always by the owner" } : { ...asked, rules };
  };
}

/** Design work the owner has not approved yet: no code, whatever the mode says; in the mockups stage only drafts in their own folder. */
export function beforeCode(policy: (call: ToolCall) => PolicyOutcome, worktreePath: string, stage: "rules" | "mockups"): (call: ToolCall) => PolicyOutcome {
  const drafts = join(realpathSync(worktreePath), mockupsFolder) + sep;
  const careful = createPolicy(worktreePath);
  return (call) => {
    if (writeTools.has(call.toolName)) {
      const paths = pathKeys.map((key) => call.input[key]).filter((v): v is string => typeof v === "string").map((p) => real(isAbsolute(p) ? p : join(worktreePath, p)));
      if (stage === "mockups" && paths.length > 0 && paths.every((p) => p.startsWith(drafts))) return policy(call);
    } else if (call.toolName === "Bash") {
      const plain = careful(call);
      if (plain.decision === "allow" && plain.reason === "read-only command") return plain;
    } else return policy(call);
    return {
      decision: "deny", risk: "medium", description: tr("Zmiana przed zgodą na projekt", "Change before the design was approved"), resources: [],
      reason: `The owner has not approved the design yet, so nothing may be changed${stage === "mockups" ? ` outside ${mockupsFolder}/, and only with Write or Edit` : ""}. The shell may only read.`,
    };
  };
}

/** Follows symlinks of the deepest existing part, so a link inside the worktree cannot lead out of it. */
function real(path: string): string {
  const absolute = resolve(path);
  let existing = absolute;
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  return realpathSync(existing) + absolute.slice(existing.length);
}

function isSensitive(root: string, path: string): boolean {
  // Anywhere below the root: a project run has one repository per folder.
  const relative = path.startsWith(root + sep) ? path.slice(root.length + 1) : path;
  return /(^|\/)(\.git|\.obsidian)(\/|$)/.test(relative) || /(^|\/)\.claude\/(settings(\.local)?\.json|hooks\/|commands\/|agents\/)/.test(relative) || /(^|\/)\.mcp\.json$/.test(relative);
}


/** One word of a command: no quotes, spaces, `$`, backticks, `;`, `|`, `&`, `<`, `>`, `*`, `(`, `{` or `\`, so the shell has nothing to interpret. */
const plainToken = /^[\w./@=:+,%^~-]+$/;
const listFlags = /^-[alh1trSdRAFsp]+$/;
const catFlags = /^-[nbs]+$/;
const countFlags = /^-[lwcm]+$/;
/** ripgrep flags that only select and print. `--pre`, `--hostname-bin`, `-g` and config flags are left out on purpose. */
const rgFlags = new Set([
  "-n", "-i", "-l", "-c", "-w", "-F", "-S", "-s", "-v", "-H", "-I", "-o", "--files", "--files-with-matches", "--count", "--no-heading", "--hidden",
  "--line-number", "--ignore-case", "--fixed-strings", "--word-regexp", "--smart-case", "--no-ignore",
]);
const rgValueFlags = new Set(["-t", "--type", "-A", "-B", "-C", "-m", "--max-count", "--max-depth"]);
/** git subcommands and flags that cannot write, run a configured program or leave the worktree. */
const gitCommands = new Set(["status", "diff", "log", "show", "ls-files", "rev-parse"]);
const gitFlags = new Set([
  "--stat", "--name-only", "--name-status", "--oneline", "--short", "--cached", "--staged", "--no-color", "--porcelain", "--shortstat", "--numstat",
  "--graph", "--decorate", "--summary", "--branch", "-s", "-p", "-b", "--show-toplevel", "--abbrev-ref", "--is-inside-work-tree",
]);

/**
 * True only for a single, plainly written reading command inside the worktree: `pwd`, `ls`, `cat`, `head`, `tail`, `wc`, `rg`,
 * `grep` and a few `git` subcommands. Paths are resolved through symlinks like the file tools'.
 */
export function isReadOnlyCommand(command: string, root: string, inside: (path: string) => boolean): boolean {
  const tokens = command.trim().split(/ +/);
  return tokens.every((token) => plainToken.test(token) && !token.startsWith("=")) && readsOnly(tokens, root, inside, false);
}

/**
 * True when every command of the line only reads: pipelines and `;`, quoted patterns and variables included (ADR-028).
 * A line the splitter does not follow is not recognised, and what is not recognised is asked about, never allowed.
 */
function isReadOnlyLine(command: string, root: string, readable: (path: string) => boolean): boolean {
  const steps = splitLine(command.trim());
  return steps?.every((stages) => stages.every((words, i) => readsOnly(words, root, readable, i > 0))) ?? false;
}

/** One command with its arguments; `piped` means it reads what the previous one printed, so it needs no file. */
function readsOnly([name, ...args]: string[], root: string, readable: (path: string) => boolean, piped: boolean): boolean {
  const path = (token: string) => !token.startsWith("~") && readable(real(isAbsolute(token) ? token : join(root, token)));
  const flagOrPath = (args: string[], flag: RegExp) => args.every((a) => (a.startsWith("-") ? flag.test(a) : path(a)));
  const hasFile = piped || args.some((a) => !a.startsWith("-"));

  switch (name) {
    case "pwd": return args.length === 0;
    case "gh": return ghReads.test(args.slice(0, 2).join(" ")) && !args.includes("--web") && !args.includes("-w");
    case "ls": return flagOrPath(args, listFlags);
    case "cat": return hasFile && flagOrPath(args, catFlags);
    case "wc": return hasFile && flagOrPath(args, countFlags);
    case "head":
    case "tail": {
      let files = 0;
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === "-n" || arg === "-c") {
          if (!/^\d+$/.test(args[++i] ?? "")) return false;
        } else if (/^-\d+$/.test(arg)) continue;
        else if (arg.startsWith("-") || !path(arg)) return false;
        else files++;
      }
      return piped || files > 0;
    }
    case "echo": return true; // only prints: redirects and substitutions never get this far
    case "grep": return readOnlyGrep(args, path);
    case "cut": return readOnlyCut(args, path);
    case "sed": // only printing a range of lines
      return args[0] === "-n" && /^\d+(,(\d+|\$))?p$/.test(args[1] ?? "") && (piped || args.length > 2) && args.slice(2).every((a) => !a.startsWith("-") && path(a));
    case "sort": return flagOrPath(args, /^-[nrufbh]+$/); // `-o` writes
    case "uniq": return args.every((a) => /^-[cdui]+$/.test(a)) || (args.filter((a) => !a.startsWith("-")).length === 1 && flagOrPath(args, /^-[cdui]+$/)); // a second file is the output
    case "rg": return readOnlyRipgrep(args, path);
    case "git": return readOnlyGit(args, path);
    default: return false;
  }
}

/** `-f` (patterns from a file), `-R` and `-S` (follow symlinks) are left out on purpose. */
function readOnlyGrep(args: string[], path: (token: string) => boolean): boolean {
  let pattern = false;
  let endOfFlags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!endOfFlags && arg === "--") endOfFlags = true;
    else if (!endOfFlags && arg.startsWith("-")) {
      if (arg === "-e") {
        if (args[++i] === undefined) return false;
        pattern = true;
      } else if (/^-[ABCm]$/.test(arg)) {
        if (!/^\d+$/.test(args[++i] ?? "")) return false;
      } else if (!/^-([nivEFclowhHrqsxaI]+|[ABCm]\d+)$/.test(arg) && !/^--(include|exclude|exclude-dir)=/.test(arg)) return false;
    } else if (!pattern) pattern = true;
    else if (!path(arg)) return false;
  }
  return pattern;
}

function readOnlyCut(args: string[], path: (token: string) => boolean): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (/^-[cfdb]$/.test(arg)) i++;
    else if (!/^-([cfdb].+|s)$/.test(arg) && (arg.startsWith("-") || !path(arg))) return false;
  }
  return true;
}

function readOnlyRipgrep(args: string[], path: (token: string) => boolean): boolean {
  let pattern = args.includes("--files");
  let endOfFlags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!endOfFlags && arg === "--") endOfFlags = true;
    else if (!endOfFlags && arg.startsWith("-")) {
      if (rgValueFlags.has(arg)) i++;
      else if (!rgFlags.has(arg)) return false;
    } else if (!pattern) pattern = true; // the first word that is not a flag is what to look for, not a path
    else if (!path(arg)) return false;
  }
  return pattern;
}

function readOnlyGit(args: string[], path: (token: string) => boolean): boolean {
  const [subcommand, ...rest] = args;
  if (!subcommand || !gitCommands.has(subcommand)) return false; // also refuses `git -c core.pager=… log`
  let endOfFlags = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (!endOfFlags && arg === "--") endOfFlags = true;
    else if (!endOfFlags && arg.startsWith("-")) {
      if (arg === "-n") {
        if (!/^\d+$/.test(rest[++i] ?? "")) return false;
      } else if (!gitFlags.has(arg) && !/^-\d+$/.test(arg) && !/^--max-count=\d+$/.test(arg)) return false;
    } else if (!path(arg)) return false;
  }
  return true;
}

const mkdirFlags = /^-p$/;
const copyFlags = /^-[rRpn]+$/;
const moveFlags = /^-[nf]+$/;
const removeFlags = /^-[rf]+$/;

/**
 * True only for a single, plainly written `mkdir`, `touch`, `cp`, `mv` or `rm` whose every path is strictly inside the worktree
 * (never the worktree itself) and none of them is agent or git configuration (`.git`, `.claude` settings, `.mcp.json`).
 * Same plain spelling as the reading commands, so no glob, pipe or substitution can widen what the command touches.
 */
export function isScopedFileCommand(command: string, root: string, inside: (path: string) => boolean): boolean {
  const tokens = command.trim().split(/ +/);
  if (tokens.some((token) => !plainToken.test(token))) return false;
  const [name, ...args] = tokens;
  const flags = { mkdir: mkdirFlags, touch: /^$/, cp: copyFlags, mv: moveFlags, rm: removeFlags }[name as "mkdir" | "touch" | "cp" | "mv" | "rm"];
  if (!flags) return false;
  const paths: string[] = [];
  let endOfFlags = false;
  for (const arg of args) {
    if (!endOfFlags && arg === "--") endOfFlags = true;
    else if (!endOfFlags && arg.startsWith("-")) {
      if (!flags.test(arg)) return false;
    } else paths.push(arg);
  }
  const minimum = name === "cp" || name === "mv" ? 2 : 1;
  if (paths.length < minimum) return false;
  return paths.every((token) => {
    if (token.startsWith("~")) return false;
    const resolved = real(isAbsolute(token) ? token : join(root, token));
    return inside(resolved) && resolved !== root && !isSensitive(root, resolved);
  });
}

const maxChain = 6;

/**
 * "read" when every command of the line only reads (see `isReadOnlyLine`); `readable` may reach further than `inside`.
 * "write" when it is one plain command, or several joined by ` && ` of which every one is plain on its own, at least one of them
 * changing files. A line that changes anything gets no pipes, quotes or variables. Null otherwise.
 */
export function classifyShell(
  command: string, root: string, inside: (path: string) => boolean, readable: (path: string) => boolean = inside,
): "read" | "write" | null {
  if (isReadOnlyLine(command, root, readable)) return "read";
  const parts = command.trim().split(" && ");
  if (parts.length > maxChain) return null;
  let kind: "read" | "write" = "read";
  for (const part of parts) {
    if (isReadOnlyCommand(part, root, inside)) continue;
    if (isScopedFileCommand(part, root, inside)) kind = "write";
    else return null;
  }
  return kind;
}

/** `gh` subcommands that only read what is on GitHub. */
const ghRead = "run +(?:list|view|watch)|pr +(?:list|view|diff|checks|status)|issue +(?:list|view|status)|workflow +(?:list|view)|repo +view|release +(?:list|view)";
const ghReads = new RegExp(`^(?:${ghRead})$`);
const ghCi = "run +rerun|workflow +run";
const isCiRerun = ([name, ...args]: string[]) => name === "gh" && new RegExp(`^(?:${ghCi})$`).test(args.slice(0, 2).join(" "));
/** Any other `gh` acts under the owner's login, so it is asked about. A download is checked for where it writes. */
const ghStop = (rerunCi: boolean) => new RegExp(`\\bgh\\s(?!\\s*(?:${ghRead}|run +download${rerunCi ? `|${ghCi}` : ""})(?![\\w-]))`);

/** Tool folders in the home folder that hold no work of the owner: toolchains, caches, this app's copies. */
const homeTools = /^(\.[^/]+|Library\/(Caches|pnpm|Developer))(\/|$)/;

/**
 * True for a place that holds the owner's own things: the home folder (but for tool folders), other disks, and every folder
 * above the home folder, since walking it walks the home folder too. System folders are not the owner's data.
 */
export function ownersData(path: string): boolean {
  const home = real(homedir());
  if (path === home || home.startsWith(path.endsWith(sep) ? path : path + sep)) return true;
  if (path.startsWith(home + sep)) return !homeTools.test(path.slice(home.length + 1));
  return path === "/Volumes" || path.startsWith("/Volumes/");
}

const readRule = "read:";

/** What a yes to one path opens: its repository, else its folder, else the file alone; null for no such place, the whole home folder or a whole disk. */
function folderToOpen(path: string): string | null {
  const home = real(homedir());
  const whole = (p: string) => p === home || home.startsWith(p.endsWith(sep) ? p : p + sep) || /^\/Volumes(\/[^/]+)?$/.test(p);
  if (!existsSync(path) || whole(path)) return null;
  for (let up = path; !whole(up) && up !== dirname(up); up = dirname(up)) if (existsSync(join(up, ".git"))) return up;
  const folder = statSync(path).isDirectory() ? path : dirname(path);
  return whole(folder) ? path : folder;
}

/** Of the paths the owner wrote, those that open for reading: they exist, hold the owner's own work and no secrets, and are not the whole home folder or a whole disk. */
export const openedByOwner = (paths: readonly string[]): string[] => paths.map((p) => p.replace(/^~(?=\/)/, homedir())).filter((p) => {
  const path = real(p);
  return ownersData(path) && !secretPlaces.test(path) && folderToOpen(path) !== null;
});

/**
 * The paths a command line names outright: absolute, from the home folder, or climbing out with `..`; resolved, symlinks followed.
 * shortcut: reads the text of the command, so a path built by a variable, a script or a program is not seen; this stops an
 * agent that wanders, not one that hides. Upgrade to the system sandbox of Claude Code when that is needed.
 */
export function pathsNamed(command: string, root: string): string[] {
  const home = homedir();
  // A heredoc's body is text handed to a program (a script, a message), not arguments: prose in it is no path.
  const typed = command.replace(/(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n[ \t]*\3(?=\n|$)/g, "$1");
  return (typed.match(/(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|[^\s;&|()<>"'])+/g) ?? []).flatMap((token) => {
    const text = token.replace(/["']/g, "").replace(/^[\w-]+=(?=[/~$.])/, "") // `--dir=/x`, `OUT=~/y`
      .replace(/^(?:~(?=\/|$)|\$HOME(?![\w])|\$\{HOME\})/, home);
    if (!(text.startsWith("/") || text.startsWith("..")) || /^\/\/|\s/.test(text)) return []; // `//` starts a comment or a URL part
    const plain = text.replace(/[*?[{$].*$/, ""); // up to the first pattern or variable: what is above it is what gets walked
    if (plain === "" ) return [];
    return [real(isAbsolute(plain) ? plain : join(root, plain))];
  });
}

/** Where secrets live. Reading them is asked about even in trusted mode. */
const secretPlaces = /(^|\/)(dev\.commandcenter\.desktop\/data\/learning|\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.claude|\.config\/(gh|gcloud)|Library\/(Keychains|Cookies)|Library\/Application Support\/(Google|Firefox|BraveSoftware|com\.apple\.sharedfilelist))(\/|$)|(^|\/)(\.env(\..+)?|\.netrc|id_(rsa|ed25519)|credentials\.json)$/;
/** What still asks in trusted mode. Everything else in the shell runs. */
const trustedStops: [RegExp, PolicyOutcome["risk"]][] = [
  ...criticalBash.map((r): [RegExp, PolicyOutcome["risk"]] => [r, "critical"]),
  [paidOrLive, "high"], [/\bgit\s+push\b/, "high"], [/\b(npm|pnpm|yarn|bun)\s+(publish|login|logout|token)\b/, "high"], [/\b(ssh|scp|sftp|rsync)\b/, "high"],
  // Only a subcommand that changes something: the bare word turns up in `echo brew …` and in paths.
  [/\bbrew\s+(-\S+\s+)*["']?(install|uninstall|reinstall|remove|rm|upgrade|update|tap|untap|services|link|unlink|cleanup|autoremove|bundle|pin|\$(?!\())/, "high"], [/\b(chown|launchctl|osascript|crontab|pkill|killall)\b/, "high"], [/\bdefaults\s+(write|delete)\b/, "high"], [/\bsecurity\s/, "high"],
  [/\bgit\s+config\s+(--global|--system)\b/, "high"], [/\bchmod\s+(-\w*R|--recursive)/, "high"],
];
/** What the classifier is not left to judge. */
const autoStops: [RegExp, PolicyOutcome["risk"]][] = [
  ...criticalBash.map((r): [RegExp, PolicyOutcome["risk"]] => [r, "critical"]),
  [paidOrLive, "high"], [/\bgit\s+push\b/, "high"], [/\b(npm|pnpm|yarn|bun)\s+publish\b/, "high"],
];
const destructiveVerbs = /\b(rm|mv|cp|ln|chmod|truncate|tee|dd|install|rmdir|unlink|shred)\b/;
/** The verb itself is not a target, wherever the step runs. */
const bareVerb = new RegExp(`^(?:${destructiveVerbs.source.slice(3, -3)})$`);

/**
 * Trusted mode, chosen by the owner in Settings: reads anywhere except where secrets live, writes inside the worktree
 * (still not agent or git configuration), the network, and nearly every shell command. A shell command can do anything the owner
 * can, so the only protection left is the short list above plus any destructive verb or redirect aimed outside the worktree.
 */
function trustedOutcome(
  toolName: string, input: Record<string, unknown>, root: string, inside: (path: string) => boolean,
  outcome: (decision: PolicyOutcome["decision"], risk: PolicyOutcome["risk"], description: string, reason: string, resources?: string[]) => PolicyOutcome,
  rerunCi: boolean,
): PolicyOutcome | null {
  if (readTools.has(toolName)) {
    const requested = pathKeys.map((key) => input[key]).filter((v): v is string => typeof v === "string");
    const paths = requested.map((p) => real(isAbsolute(p) ? p : join(root, p)));
    const secret = paths.find((p) => !inside(p) && secretPlaces.test(p));
    if (secret) return outcome("ask", "high", tr(`Odczyt miejsca z sekretami: ${secret}`, `Read from a place with secrets: ${secret}`), "secrets", paths);
    return outcome("allow", "low", tr(`${toolName} (tryb zaufany)`, `${toolName} (trusted mode)`), "trusted read", paths);
  }
  if (toolName === "WebFetch" || toolName === "WebSearch") {
    return outcome("allow", "medium", toolName === "WebFetch" ? tr("Pobranie strony (tryb zaufany)", "Fetch a page (trusted mode)") : tr("Wyszukiwanie w sieci (tryb zaufany)", "Web search (trusted mode)"), "trusted network");
  }
  if (toolName === "Bash") {
    const command = typeof input["command"] === "string" ? input["command"] : "";
    const shown = command.length > 300 ? `${command.slice(0, 300)}…` : command;
    const stop = trustedStops.find(([pattern]) => pattern.test(command)) ?? (ghStop(rerunCi).test(command) ? ([null, "high"] as const) : undefined);
    if (stop) return outcome("ask", stop[1], tr(`Polecenie w terminalu: ${shown}`, `Terminal command: ${shown}`), "trusted stop", [`cwd: ${root}`]);
    const outside = destructiveAimedOutside(command, root, inside);
    if (outside) return outcome("ask", "high", tr(`Polecenie zmienia coś poza worktree (${outside}): ${shown}`, `The command changes something outside the worktree (${outside}): ${shown}`), "outside the worktree", [`cwd: ${root}`]);
    return outcome("allow", "medium", tr(`Polecenie w terminalu (tryb zaufany): ${shown}`, `Terminal command (trusted mode): ${shown}`), "trusted shell", [`cwd: ${root}`]);
  }
  return null; // writes by the file tools and unknown tools follow the careful rules
}

/** Temporary folders of macOS, as resolved paths. Only things strictly inside them count, never the folders themselves. */
const scratch = (path: string) => ["/private/tmp/", "/private/var/folders/", "/tmp/", "/var/folders/"].some((folder) => path.startsWith(folder));

/** The steps of a command line: split at `&&`, `||`, `;` and line ends outside quotes. A pipeline stays whole, for `| xargs rm`. */
const shellSteps = (command: string) =>
  (command.match(/(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|\|(?!\|)|&(?!&)|[^"'\\;&|\n])+/g) ?? []).map((s) => s.replace(/^[\s&|(]+/, "").trim());

/**
 * `cp` and `ln -s` change only where they write: what they copy or point at is read. Returns that destination, or null
 * when the step is anything more than one such command, so that every path of it is checked. A link that the line names
 * again is not trusted: writing through it would reach its source.
 */
function copyDestination(step: string, command: string): string[] | null {
  const words = step.replace(/(?:\d?>>?|<)\s*(?:&\d|[^\s;&|()<>]+)/g, " ").trim();
  const link = /^ln\s+-\w*s\w*\s/.test(words);
  if (!link && !/^cp\s/.test(words)) return null;
  // Another command inside the step (a pipe, a substitution that removes something) keeps the strict rule; `cp -l`/`-s` link.
  if (/\||`/.test(words) || destructiveVerbs.test(words.slice(2)) || (!link && /\s-\w*[ls]/.test(words))) return null;
  const target = words.split(/\s+/).at(-1)!;
  if (words.split(/\s+/).filter((w) => !w.startsWith("-")).length < 3) return null; // `ln -s X` writes where it stands
  if (link && command.split(target).length > 2) return null;
  return [target];
}

/**
 * A step with a destructive verb and any path that resolves outside the worktree (symlinks followed) or is a variable or `~`;
 * or a redirect to such a path. A `cd` moves where the later relative paths point; it is not a target itself.
 */
function destructiveAimedOutside(command: string, root: string, inside: (path: string) => boolean): string | null {
  const unquoted = (token: string) => token.replace(/^["']|["']$/g, "");
  let cwd: string | null = root; // null: moved somewhere this cannot follow
  const at = (token: string) => {
    const path = unquoted(token).replace(/^\$\{?PWD\}?(?=\/|$)/, cwd ?? "$PWD").replace(/^\$\{?TMPDIR\}?\//, "/tmp/");
    if (path.includes("$") || path.startsWith("~") || path === "-" || (cwd === null && !isAbsolute(path))) return null;
    return { path, resolved: real(isAbsolute(path) ? path : join(cwd!, path)) }; // also catches a symlink that leads out
  };
  const values = new Map<string, string>(); // variables set to a plain text, so `$L/owner` can be read
  let spelled = false; // the last `cd` named its folder in full, not as `..` from somewhere
  const own: string[] = []; // temporary folders this very command creates, so it may also remove them
  const setOnce = (name: string) => command.match(new RegExp(`(?:\\b${name}\\+?=|\\b(?:for|read|unset|-v)\\b[^;\\n]*\\b${name}\\b)`, "g"))?.length === 1;
  const expand = (text: string) => [...values].reduce((t, [name, value]) => t.replace(new RegExp(`\\$(?:${name}(?!\\w)|\\{${name}\\})`, "g"), () => value), text);
  for (let step of shellSteps(command)) {
    step = expand(step);
    // The temporary folder by its name, so `L=$TMPDIR/e2e.log` is read like any other path; not when the line moves it.
    if (!/\bTMPDIR\+?=/.test(command)) step = step.replace(/\$(?:TMPDIR(?!\w)|\{TMPDIR\})(?=\/)/g, "/tmp");
    const set = /^([A-Za-z_]\w*)=("[^"$`\\]*"|'[^']*'|[^\s"'$`\\()<>]+)$/.exec(step);
    // Only a variable the whole line sets once: a loop or a `read` could put anything in it.
    if (set && setOnce(set[1]!)) values.set(set[1]!, unquoted(set[2]!));
    // `D=$(mktemp -d …)`: a new folder in the temporary place, whatever its name turns out to be.
    const made = /^([A-Za-z_]\w*)=\$\(mktemp(?: -d)?(?: (\/(?:private\/)?tmp\/[\w.-]+))?\)$/.exec(step);
    if (made && setOnce(made[1]!)) {
      values.set(made[1]!, `/tmp/cc-mktemp-${made[1]}`);
      own.push(`/tmp/cc-mktemp-${made[1]}`);
    }
    // A loop over version numbers: they behave alike. Other words could name a link that leads out, and only one is checked.
    const loop = /^for ([A-Za-z_]\w*) in (\d[\w.-]*(?: +\d[\w.-]*)*)$/.exec(step);
    const words = loop?.[2]!.split(/ +/) ?? [];
    if (loop && setOnce(loop[1]!)) values.set(loop[1]!, words[0]!);
    // A lock taken by `if mkdir X; then … rm -r X`: only the branch where this command created X.
    const lock = /^if mkdir (\/(?:private\/)?tmp\/[\w.-]+)(?: 2>\/dev\/null)?$/.exec(step);
    if (lock && !/\b(?:else|elif)\b[\s\S]*\brm(?:dir)?\b/.test(command)) own.push(lock[1]!);
    const moved = /^(?:cd|pushd)\s+("[^"]*"|'[^']*'|[^\s)]+)[\s)]*(?:\d?>\S+\s*)*$/.exec(step);
    if (moved) { cwd = at(moved[1]!)?.resolved ?? null; spelled = isAbsolute(unquoted(moved[1]!)); continue; }
    if (/(?:^|\s)(?:cd|pushd|popd)(?:\s|$)/.test(step)) cwd = null;
    const recursiveRemove = /\brm\b[^|]*\s(-\w*[rR]\w*|--recursive)\b/.test(step);
    const leaves = (token: string): boolean => {
      const t = unquoted(token);
      if (t === "" || t.startsWith("-")) return false;
      const target = at(t);
      if (!target) return true;
      if (inside(target.resolved)) return false;
      const bare = target.path.replace(/["']/g, ""); // `"$D"/cache` keeps a quote in the middle
      if (own.some((folder) => bare === folder || bare.startsWith(`${folder}/`)) && !/[*?[{]|\.\./.test(bare)) return false;
      // A file the agent keeps for itself in the temporary folder, named outright. Not a whole tree, a pattern or a climb out of the worktree.
      // The same file named from inside: after a `cd` into the temporary place, `run.log` is as outright as its full path.
      const outright = isAbsolute(target.path) || (spelled && cwd !== null && scratch(cwd) && !target.path.includes(".."));
      return !(outright && scratch(target.resolved) && !recursiveRemove && !/[*?[{]/.test(target.path));
    };
    if (/\bgh\s+run\s+download\b/.test(step)) {
      const to = /(?:\s-D|\s--dir)(?:\s+|=)("[^"]*"|'[^']*'|[^\s;&|()<>]+)/.exec(step)?.[1];
      if (to && leaves(to)) return unquoted(to);
      if (!to && (cwd === null || !(inside(cwd) || scratch(cwd)))) return "gh run download";
    }
    if (destructiveVerbs.test(step)) {
      const token = (copyDestination(step, expand(command)) ?? step.split(/[\s;&|]+/)).find((t) => !bareVerb.test(t) && leaves(t));
      if (token) return unquoted(token);
    }
    for (const match of step.matchAll(/>>?\s*("[^"]*"|'[^']*'|[^\s;&|()<>]+)/g)) {
      const target = unquoted(match[1] ?? "");
      if (target === "/dev/null" || target.startsWith("&")) continue;
      if (leaves(target)) return target;
    }
  }
  return null;
}
