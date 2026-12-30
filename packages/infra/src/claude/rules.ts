import { tr } from "@command-center/contracts";
import type { PolicyOutcome } from "@command-center/core";

type Rules = NonNullable<PolicyOutcome["rules"]>;

/** Programs that run whatever they are given, or change and send things: "always" would mean "anything". */
const never = new Set([
  "sudo", "rm", "sh", "bash", "zsh", "node", "python", "python3", "ruby", "perl", "deno", "eval", "exec", "env", "xargs", "find", "nohup", "timeout",
  "sed", "awk", "osascript", "ssh", "scp", "sftp", "rsync", "curl", "wget", "chmod", "chown", "dd", "mkfs", "launchctl", "crontab", "pkill", "killall",
  "kill", "security", "defaults", "mv", "cp", "ln", "tee", "truncate", "install", "rmdir", "unlink", "shred", "npx", "pnpx", "bunx", "brew", "docker",
]);
/** For these the subcommand is what matters. */
const subcommands: Record<string, ReadonlySet<string> | null> = {
  git: new Set(["add", "commit", "fetch", "status", "diff", "log", "show", "blame", "branch", "stash", "remote", "ls-files", "rev-parse", "merge-base", "rev-list", "grep"]),
  npm: new Set(["run", "test", "ci", "install", "ls"]), pnpm: new Set(["run", "test", "install", "ls"]),
  yarn: new Set(["run", "test", "install"]), bun: new Set(["run", "test", "install"]), cargo: new Set(["build", "test", "check", "clippy", "fmt"]),
  gh: null,
};
const ghReads = new Set(["list", "view", "status", "checks", "diff"]);
const word = /^[a-zA-Z][\w.:-]*$/;

/**
 * Commands that cost money or change what users get: EAS, store uploads and deployments. They ask every time, in every mode.
 * shortcut: it reads the command line, not what a script does inside; extend it when a project gets a new way to deploy.
 */
export const paidOrLive = new RegExp([
  // `eas`, `npx eas-cli@latest`…; only its lists and views pass
  String.raw`(?<![\w.-])eas(?:-cli)?(?:@[\w.-]+)?["']?[\s\\]+(?:-\S+\s+)*(?!(?:[\w-]+:(?:list|view)|whoami|help)(?![\w:-]))[a-z]`,
  String.raw`\bnode\s+\S*[eE]as-?[bB]uild\S*(?![^;&|\n]*--prepare-only)`,
  String.raw`\b(?:npm|pnpm|yarn|bun)\s(?:[^;&|\n]*[\s:])?(?:eas:\w|(?:deploy|submit)(?![\w-]*\.))`,
  String.raw`\bfirebase(?:-tools)?(?:@[\w.-]+)?\s[^;&|\n]*\b(?:deploy|delete|disable|clone|import)\b`,
  String.raw`\bgcloud\s[^;&|\n]*\b(?:deploy|submit|create|delete|update|enable|import|execute)\b`,
  String.raw`(?<![\w./-])vercel(?:@[\w.-]+)?(?=\s*(?:$|[;&|\n]|-))`,
  String.raw`\b(?:vercel|netlify|wrangler)(?:@[\w.-]+)?\s[^;&|\n]*\b(?:deploy|publish|promote|rollback|redeploy)\b`,
  String.raw`(?<![\w./-])fastlane\s+[a-z]`, String.raw`\baltool\b[^;&|\n]*--upload`,
].join("|"));

/**
 * What "always allow" would cover for a shell command: one rule per command of the line (program and subcommand).
 * Empty when any part is something to ask about every time, so a chain cannot smuggle it in.
 * `plain` says which parts need no rule because they pass on their own.
 */
export function shellRules(command: string, plain: (part: string) => boolean): Rules {
  if (paidOrLive.test(command)) return [];
  const line = command.replace(/ (2>&1|2>\/dev\/null|>\/dev\/null)(?= |$)/g, "").trim();
  if (/[`<>\n\\]|\$\(/.test(line)) return [];
  const rules = new Map<string, string>();
  for (const part of line.split(/&&|\|\||[;|&]/).map((p) => p.trim())) {
    if ((part.match(/["']/g)?.length ?? 0) % 2 !== 0) return []; // a separator inside quotes
    if (part === "" || plain(part)) continue;
    const [program = "", first = "", second = ""] = part.split(/ +/);
    if (!word.test(program) || never.has(program)) return [];
    let key = program;
    if (program in subcommands) {
      if (program === "gh") {
        if (!word.test(first) || !ghReads.has(second)) return [];
        key = `gh ${first} ${second}`;
      } else {
        if (!subcommands[program]!.has(first)) return [];
        key = first === "run" ? `${program} run ${second}` : `${program} ${first}`;
        if (first === "run" && !word.test(second)) return [];
      }
    }
    rules.set(`sh:${key}`, tr(`polecenie „${key}”`, `the “${key}” command`));
  }
  return [...rules].map(([key, label]) => ({ key, label }));
}
