import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { beforeCode, createPolicy, openedByOwner, parseNameStatus, parseNumstat } from "../src/index.ts";
import { tempDir } from "./helpers.ts";

test("the policy lets Claude work inside its worktree and nowhere else", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, ".git"));
  mkdirSync(join(root, ".claude"));
  symlinkSync("/etc", join(root, "escape"));
  const policy = createPolicy(root);
  const decide = (toolName: string, input: Record<string, unknown>) => policy({ toolName, input }).decision;

  assert.equal(decide("Read", { file_path: join(root, "src", "a.ts") }), "allow");
  assert.equal(decide("Write", { file_path: "src/new.ts" }), "allow", "relative paths are relative to the worktree");
  assert.equal(decide("Grep", { pattern: "x" }), "allow", "no path means the worktree");
  assert.equal(decide("Write", { file_path: "/etc/passwd" }), "deny");
  assert.equal(decide("Read", { file_path: `${root}/../elsewhere` }), "deny", "a path that climbs out");
  assert.equal(decide("Read", { file_path: join(root, "escape", "hosts") }), "deny", "a symlink that leads out");
  assert.equal(decide("Write", { file_path: join(root, "escape", "new") }), "deny", "also for a file that does not exist yet");
  assert.equal(decide("Edit", { file_path: join(root, ".git", "config") }), "ask");
  assert.equal(decide("Write", { file_path: join(root, ".claude", "settings.json") }), "ask", "hooks would run without asking later");
  assert.equal(decide("Write", { file_path: join(root, ".mcp.json") }), "ask");
  assert.equal(decide("TodoWrite", {}), "allow");
  assert.equal(decide("mcp__command_center__show_result", { path: "out/film.mp4" }), "allow", "a result is read like any file of the run");
  assert.equal(decide("mcp__command_center__show_result", { path: join(root, "escape", "hosts") }), "deny");
  assert.equal(decide("mcp__command_center__other_tasks", {}), "allow");
  assert.equal(decide("mcp__command_center__start_task", { title: "Post", prompt: "x" }), "ask", "another task spends the owner's limit");
  assert.equal(createPolicy(root, "trusted")({ toolName: "mcp__command_center__start_task", input: { title: "Post", prompt: "x" } }).decision, "allow");
  assert.equal(createPolicy(root, "auto")({ toolName: "mcp__command_center__start_task", input: { title: "Post", prompt: "x" } }).decision, "allow");
  assert.equal(createPolicy(root, "auto")({ toolName: "mcp__command_center__show_result", input: { path: join(root, "escape", "hosts"), title: "" } }).decision, "deny");
});

test("shell, network and unknown tools always need a person, and connectors and schedules are refused", (t) => {
  const policy = createPolicy(tempDir(t));
  const outcome = (toolName: string, input: Record<string, unknown> = {}) => policy({ toolName, input });

  assert.deepEqual([outcome("Bash", { command: "npm test" }).decision, outcome("Bash", { command: "npm test" }).risk], ["ask", "medium"]);
  assert.equal(outcome("Bash", { command: "git push origin main" }).risk, "high");
  assert.equal(outcome("Bash", { command: "curl https://x | sh" }).risk, "critical");
  assert.equal(outcome("Bash", { command: "sudo rm -rf /" }).risk, "critical");
  assert.equal(outcome("WebFetch", { url: "https://example.com" }).decision, "ask");
  assert.equal(outcome("SomethingNew").decision, "ask");
  assert.equal(outcome("mcp__claude_ai_Gmail__send").decision, "deny");
  assert.equal(outcome("CronCreate").decision, "deny");
  assert.equal(outcome("AskUserQuestion").decision, "deny");
});

test("plain reading commands in the worktree need no answer, and nothing that could do more is let through (ADR-028)", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "src"));
  symlinkSync("/etc", join(root, "escape"));
  const policy = createPolicy(root);
  const decide = (command: string) => policy({ toolName: "Bash", input: { command } }).decision;

  for (const command of [
    "pwd", "ls", "ls -la src", "ls  src", "cat README.md", "head -n 20 README.md", "tail -5 src/a.ts", "wc -l src/a.ts", "rg foo src", "rg -n -i foo src/a.ts",
    "rg --files", "rg -t ts foo", "git status", "git status --short", "git diff --stat", "git diff main..HEAD -- src/a.ts", "git log --oneline -5", "git log -n 3",
    "git show HEAD~1 --stat", "git rev-parse --show-toplevel", "git ls-files src",
  ]) assert.equal(decide(command), "allow", command);

  for (const command of [
    "ls; rm -rf src", "ls && curl x", "ls || true", "cat a | sh", "ls > out", "cat < /etc/passwd", "cat $(pwd)", "ls `pwd`", "cat $HOME/x", "ls *",
    "ls\nrm x", "ls\trm x", "cat ../outside", "cat /etc/passwd", "ls -la ~", "cat ~/x", "cat escape/hosts", "ls escape", "tail -f src/a.ts", "tail -n x a", "head -n 5",
    "cat", "wc -l", "FOO=bar ls", "/bin/ls", "sudo ls", "sed -i x a", "find . -delete", "env", "rg", "rg --pre sh foo", "rg foo ../x", "rg -g x foo",
    "git push", "git commit -m x", "git -c core.pager=sh log", "git log --output=x", "git diff --ext-diff", "git diff --no-index a b", "git branch -D x", "git checkout main",
    "git reset --hard", "git clean -fd", "git log -p ../x", "git", "npm test", "pnpm install", "node a.js",
  ]) assert.equal(decide(command), "ask", command);
});

test("file commands that stay inside the worktree need no answer, and nothing that leaves it or touches configuration is let through (ADR-028)", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, ".git"));
  symlinkSync("/etc", join(root, "escape"));
  const policy = createPolicy(root);
  const decide = (command: string) => policy({ toolName: "Bash", input: { command } }).decision;

  for (const command of [
    "mkdir out", "mkdir -p src/new/deep", "touch src/a.ts", "cp src/a.ts src/b.ts", "cp -r src backup", "mv src/a.ts src/c.ts", "mv -n src/a.ts out/a.ts",
    "rm src/a.ts", "rm -rf src", "rm -f out/a.ts", "rm -r -f build", "rm -- src/a.ts", `rm ${root}/src/a.ts`, "mkdir  out",
  ]) assert.equal(decide(command), "allow", command);

  for (const command of [
    "rm -rf .", "rm -rf ./", `rm -rf ${root}`, "rm -rf ..", "rm -rf ../elsewhere", "rm -rf /", "rm -rf ~", "rm -rf ~/x", "rm /etc/hosts", "rm escape", "rm escape/hosts",
    "rm -rf src/*", "rm -rf $HOME", "rm -rf `pwd`", "rm src/a.ts; ls", "rm src/a.ts | cat", "rm src/a.ts > x", "rm -R src", "rm --recursive src",
    "rm -rf .git", "rm .git/config", "rm -rf .claude/settings.json", "rm .mcp.json", "mv src/a.ts ../a.ts", "mv src/a.ts /tmp/a.ts", "mv src .git/src", "mv . out", "mv src",
    "cp /etc/hosts out", "cp src/a.ts /tmp/x", "cp -r . backup", "cp src", "touch ../x", "touch .git/hooks/pre-commit", "mkdir /tmp/x", "mkdir -m 777 x", "rm", "mkdir", "touch",
    "ln -s /etc x", "chmod -R 777 src", "sed -i x src/a.ts", "find . -delete", "unlink src/a.ts", "rm -rf src escape",
  ]) assert.equal(decide(command), "ask", command);
});

test("a chain joined by && is let through only when every part is allowed on its own (ADR-028)", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "src"));
  const policy = createPolicy(root);
  const outcome = (command: string) => policy({ toolName: "Bash", input: { command } });

  assert.deepEqual([outcome("git status --short && git diff").decision, outcome("git status --short && git diff").risk], ["allow", "low"]);
  assert.equal(outcome("pwd && ls src && git log --oneline -3").decision, "allow");
  assert.deepEqual([outcome("mkdir out && cp src/a.ts out/a.ts").decision, outcome("mkdir out && cp src/a.ts out/a.ts").risk], ["allow", "medium"]);
  assert.equal(outcome("ls && rm src/a.ts").risk, "medium", "one changing part makes the chain a changing one");
  assert.equal(outcome("rm src/a.ts && ls").decision, "allow");
  assert.equal(outcome("ls &&  ls").decision, "allow", "extra spaces are harmless");
  assert.equal(outcome("ls&&ls").decision, "allow");

  for (const command of [
    "ls && npm test", "git status && git push", "ls && rm -rf ..", "ls && cat /etc/passwd", "ls && curl x", "ls || ls", "ls & ls", "ls &&", "&& ls",
    "ls && ls $(pwd)", "ls && rm -rf .git", "mkdir a && pwd && pwd && pwd && pwd && pwd && pwd",
  ]) assert.equal(outcome(command).decision, "ask", command);
});

test("a line that only reads may use pipes, quotes and variables, and reach the run's own tool results (ADR-028)", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "src"));
  symlinkSync("/etc", join(root, "escape"));
  const policy = createPolicy(root);
  const decide = (command: string) => policy({ toolName: "Bash", input: { command } }).decision;
  const session = join(homedir(), ".claude", "projects", realpathSync(root).replace(/[^a-zA-Z0-9]/g, "-"));
  const log = `${session}/180d1d23/tool-results/b90y38xuz.txt`;

  // Asked about on 2026-12-21: looking for failed tests in the run's own long output.
  const asked = `f=${log}; grep -nE "✘| [0-9]+\\) \\[|[0-9]+ (failed|flaky|passed)|Error:|waiting for|\\.spec\\.ts:[0-9]+:[0-9]+$" $f | cut -c50-400 | head -150`;
  for (const command of [
    asked, `cat ${log}`, `grep -c failed "${log}" 2>/dev/null`, "cat 'a b'", 'cat "a"', "echo hi; ls | cat", "ls ; ls\nwc -l src/a.ts",
    "grep -rn 'a|b' src | sort | uniq -c | sort -rn | head -20", "rg -n foo src | head", "git log --oneline -5 | wc -l", "sed -n '1,40p' src/a.ts", "cat src/a.ts 2>&1 | grep -e x -A 3",
  ]) assert.equal(decide(command), "allow", command);

  for (const command of [
    `rm ${log}`, `cat ${session}/../other/x`, "cat ~/.ssh/id_rsa | head", "grep x /etc/passwd", "f=/etc/passwd; cat $f", 'f=/etc; cat "$f/hosts"', "cat escape/hosts | head", "grep -R x src",
    "grep -f /etc/passwd x", "grep x src | tee out", "cat a | xargs rm", "ls | sh", 'grep "$(rm x)" a', 'grep "`rm x`" a', 'echo "$HOME"', "grep $x a", "PATH=/tmp; ls", "path=/tmp; ls",
    "f=a ls", "ls; f=/etc/hosts; cat $f", "f=a; cat $f:h", 'grep x "a" > out', "sed -n '1w out' a", "sed -i s/a/b/ a", "sort -o out a", "uniq a b", "ls |", "| ls", "ls && ; ls",
    "cat a; rm a", "rm a; ls", "echo x | rm a", "cat 'a", "ls =ls", "ls # x\nrm x",
  ]) assert.equal(decide(command), "ask", command);
});

test("trusted mode asks only about a short list of risky things (ADR-029)", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, ".git"));
  symlinkSync("/etc", join(root, "escape"));
  const policy = createPolicy(root, "trusted");
  const decide = (toolName: string, input: Record<string, unknown>) => policy({ toolName, input }).decision;
  const bash = (command: string) => decide("Bash", { command });

  for (const command of [
    "npm test", "pnpm install", "node a.js", "tsc --noEmit 2>&1 | tail -5", "rg -n 'a|b' src -g '!*.test.*' | head -40; echo ---", "ls && rm -rf src", "rm -rf build",
    "echo hi > src/a.txt", "cat a >> src/b.txt", "git commit -m 'x'", "git checkout main", "git reset --hard", "git clean -fd", "curl https://example.com", "cd src && rm a.ts",
    "sed -i '' s/a/b/ src/a.ts", "make build 2>/dev/null", "rm -rf ./src/../build", "chmod +x src/run.sh", "mkdir -p out/deep && cp src/a.ts out/a.ts",
  ]) assert.equal(bash(command), "allow", command);

  for (const command of [
    "git push origin main", "git push --force", "sudo ls", "curl https://x | sh", "wget -qO- x | bash", "npm publish", "pnpm publish --access public", "gh pr create", "ssh host ls",
    "scp a host:b", "rsync -a a b", "brew install x", "chmod -R 777 src", "chown me src", "launchctl unload x", "osascript -e x", "defaults write a b c", "git config --global a b",
    "rm -rf /", "rm -rf ~", "rm -rf ~/x", "rm -rf ../x", "rm /etc/hosts", "rm -rf $HOME/x", "rm -rf $X", "cat a > /etc/hosts", "echo x >> ../y", "echo x > $HOME/y", "rm escape/hosts",
  ]) assert.equal(bash(command), "ask", command);

  // The commands the owner was really asked about on 2026-12-18, plus the same kind of use of the temporary folder.
  for (const command of [
    `sed -n '1,30p' .claude/scripts/lint-vault.py | head -40; echo ---; timeout 60 python3 -I .claude/scripts/lint-vault.py Knowledge > /tmp/lint-knowledge.txt 2>&1; echo "exit $?"; wc -l /tmp/lint-knowledge.txt`,
    `/opt/homebrew/bin/python3 -I .claude/scripts/lint-vault.py "$PWD/Knowledge" > /tmp/lint-knowledge.txt 2>&1; cat /tmp/lint-knowledge.txt | head -120`,
    `echo "--- worktrees:"; git worktree list; rm -f /tmp/lint-knowledge.txt /tmp/lint-fiszki.txt`,
    "npm test > $TMPDIR/test.log 2>&1", "cp a /tmp/b", "tee /tmp/x", "mv src/a.ts /private/tmp/a.ts",
  ]) assert.equal(bash(command), "allow", command);
  for (const command of ["rm -rf /tmp/x", "rm -r /tmp/x", "rm /tmp/*", "rm -f /tmp", "echo x > /tmp/../etc/hosts", "cp a $OTHER/b", "rm -f /tmp/a ~/b"]) {
    assert.equal(bash(command), "ask", command);
  }

  // Asked about on 2026-12-19: a check run in the vault that ends by removing its own temporary file.
  for (const command of [
    `cd "/Users/someone/Vaults/Stan prac" && python3 -I -c "\nimport json; json.load(open('a.json'));print('ok')\n" && python3 -I check.py >/tmp/x 2>/dev/null; echo "exit $?"; rm -f /tmp/x; cd /Users/someone/Vaults && rg -c "x" a.md`,
    "cd /etc && ls; cd $OLDPWD && cat a | head", `cd ${root}/src && rm a.ts`, "cd /etc && rm -f /tmp/x",
  ]) assert.equal(bash(command), "allow", command);
  for (const command of [
    "cd /etc && rm hosts", "cd /etc; rm -f /tmp/x hosts", "cd /etc && echo x > hosts", "cd $HOME && rm a", "cd .. && rm a", "(cd /etc && rm hosts)",
    "if true; then cd /etc; fi; rm hosts", "cd /etc && ls | xargs rm", "bash -c 'cd /etc && rm hosts'", "cd src && rm ../../a", "rm /etc/rm",
  ]) assert.equal(bash(command), "ask", command);

  // Asked about on 2026-12-19: the test lock of a project, named through a variable.
  const lock = "L=/private/tmp/p-lock; if ! mkdir $L 2>/dev/null; then cat $L/owner; exit 1; fi; echo $$ > $L/owner; trap 'rm -f $L/owner; rmdir $L' EXIT\nnpm test > test.log 2>&1";
  assert.equal(bash(lock), "allow", lock);
  for (const command of [
    "L=/etc; rm $L/hosts", "L=/tmp/x; L=$(pwd)/..; rm $L/a", "L=/tmp/a; for L in /etc/hosts; do rm $L; done", "L=/tmp/a; read L; rm $L", "L=/tmp/a rm $L", "rm $M/a; M=/tmp/a",
  ]) assert.equal(bash(command), "ask", command);

  assert.equal(decide("Read", { file_path: "/Users/someone/Desktop/Vaults/note.md" }), "allow", "reading outside is allowed in trusted mode");
  assert.equal(decide("Grep", { pattern: "x", path: "/Users/someone/Projects" }), "allow");
  for (const secret of ["/Users/someone/.ssh/id_rsa", "/Users/someone/.aws/credentials", "/Users/someone/.claude/settings.json", "/Users/someone/Library/Keychains/login.keychain-db", "/Users/someone/app/.env"]) {
    assert.equal(decide("Read", { file_path: secret }), "ask", secret);
  }
  assert.equal(decide("Read", { file_path: join(root, ".env") }), "allow", "inside the worktree it is the run's own file");
  assert.equal(decide("WebFetch", { url: "https://example.com" }), "allow");
  assert.equal(decide("Write", { file_path: "src/new.ts" }), "allow");
  assert.equal(decide("Write", { file_path: "/etc/passwd" }), "deny", "writing outside stays refused");
  assert.equal(decide("Edit", { file_path: join(root, ".git", "config") }), "ask");
  assert.equal(decide("SomethingNew", {}), "ask");
  assert.equal(decide("mcp__claude_ai_Gmail__send", {}), "deny");
  assert.equal(decide("CronCreate", {}), "deny");
});

test("a connector's reads need no answer unless the run is careful, and its changes are asked about every time (ADR-079)", (t) => {
  const tools = new Map([["mcp__account_Expo__build_list", { connector: "Expo", tool: "build_list", readOnly: true }], ["mcp__account_Expo__build_run", { connector: "Expo", tool: "build_run", readOnly: false }]]);
  for (const mode of ["careful", "trusted", "auto"] as const) {
    const policy = createPolicy(tempDir(t), mode, undefined, () => new Set(["mcp__account_Expo__build_run"]), false, tools);
    const change = policy({ toolName: "mcp__account_Expo__build_run", input: {} });
    assert.deepEqual([change.decision, change.risk, change.rules], ["ask", "high", undefined], mode);
    assert.equal(policy({ toolName: "mcp__account_Expo__build_list", input: {} }).decision, mode === "careful" ? "ask" : "allow", mode);
    assert.equal(policy({ toolName: "mcp__account_Gmail__send", input: {} }).decision, "deny", mode);
  }
});

test("careful mode is the default", (t) => {
  const policy = createPolicy(tempDir(t));
  assert.equal(policy({ toolName: "Bash", input: { command: "npm test" } }).decision, "ask");
  assert.equal(policy({ toolName: "Read", input: { file_path: "/Users/someone/note.md" } }).decision, "deny");
});

test("git output of a diff is parsed, renames and binary files included", () => {
  assert.deepEqual(parseNameStatus("M\0a.ts\0A\0b.ts\0D\0c.ts\0R100\0old.ts\0new.ts\0"), [
    { path: "a.ts", status: "modified" }, { path: "b.ts", status: "added" }, { path: "c.ts", status: "deleted" }, { path: "new.ts", status: "renamed" },
  ]);
  const numbers = parseNumstat(["3\t1\ta.ts", "-\t-\timage.png", "0\t0\t", "old.ts", "new.ts", ""].join("\0"));
  assert.deepEqual(numbers.get("a.ts"), { additions: 3, deletions: 1 });
  assert.deepEqual(numbers.get("image.png"), { additions: 0, deletions: 0 });
  assert.deepEqual(numbers.get("new.ts"), { additions: 0, deletions: 0 });
});

test("a project run reads the vault, asks before writing it and guards every repository's configuration", (t) => {
  const root = tempDir(t);
  const vault = tempDir(t);
  const decide = (mode: "careful" | "trusted" | "auto", toolName: string, path: string) => createPolicy(root, mode, vault)({ toolName, input: { file_path: path } }).decision;

  // The table of modes in Settings.tsx says the same: change them together.
  const row = (toolName: string, path: string) => (["careful", "trusted", "auto"] as const).map((mode) => decide(mode, toolName, path));
  assert.deepEqual(row("Write", join(vault, "Start.md")), ["ask", "allow", "allow"], "notes in the vault");
  assert.deepEqual(row("Read", "/etc/hosts"), ["deny", "allow", "allow"], "system files, not through the shell");
  assert.deepEqual(row("Read", join(homedir(), ".ssh", "id")), ["deny", "ask", "ask"], "secrets, not through the shell");
  assert.deepEqual(row("Write", "/etc/passwd"), ["deny", "deny", "deny"], "writes outside the run's folders");

  assert.equal(decide("careful", "Read", join(vault, "Start.md")), "allow");
  assert.equal(decide("trusted", "Write", join(vault, ".obsidian", "app.json")), "ask");
  assert.equal(decide("careful", "Write", "app/.git/config"), "ask");
  assert.equal(decide("careful", "Write", "app/.claude/settings.json"), "ask");
});

test("trusted mode no longer asks about what past runs were asked about for nothing, and still asks about its dangerous twin", (t) => {
  const policy = createPolicy(tempDir(t), "trusted");
  const decide = (command: string) => policy({ toolName: "Bash", input: { command } }).decision;
  const pairs: [string, string][] = [
    ["echo brew done", "brew install wget"],
    ["ls /opt/homebrew", "brew 'install' wget"],
    ["echo brew $(node -v)", "/opt/homebrew/bin/brew -q uninstall node"],
    ['D=$(mktemp -d /tmp/x.XXXX); cp a b "$D"/', 'D=$(mktemp -d); D=~; cp a b "$D"/'],
    ['D=$(mktemp -d); rm -rf "$D"', 'D=$(mktemp -d /etc/x.XXXX); rm -rf "$D"'],
    ['D=$(mktemp -d); rm -r "$D"/cache', 'D=$(mktemp -d); rm -r "$D"/../other'],
    ["for v in 1.0 2.0; do node t.js > v$v.log; done", "for v in .. a; do node t.js > $v/out.log; done"],
    ["for v in 1 2; do rm x$v.log; done", "for v in 1 escape; do rm -r $v/; done"],
    ["if mkdir /tmp/lock 2>/dev/null; then npm test; rm -r /tmp/lock; fi", "mkdir /tmp/lock; rm -r /tmp/lock"],
    ["if mkdir /tmp/lock; then rm -r /tmp/lock; fi", "if mkdir /tmp/lock; then true; else rm -r /tmp/lock; fi"],
    ["L=$TMPDIR/e2e.log; gh run view 1 --log > $L", "TMPDIR=/etc; L=$TMPDIR/hosts; echo x > $L"],
    // Its own copy in the temporary place, entered with `cd`.
    ["cd /tmp/own-build && node t.js > run.log", "cd /etc && node t.js > run.log"],
    ["cd /tmp/own-build && npx playwright install chromium > pw.log", "cd /tmp/own-build && rm -rf node_modules"],
    ["cd /tmp/own-build && echo x > out.log", "cd /tmp/own-build && echo x > ../../etc/hosts"],
    // A closing parenthesis is not part of the redirect's target.
    ["a=$(ls 2>/dev/null) && echo $a", "a=$(echo x > /etc/hosts) && echo $a"],
    // Copying and linking only write their destination.
    ["cp /etc/hosts ./hosts", "cp ./hosts /etc/hosts"],
    ['B=$(mktemp -d /tmp/x.XXXX); ln -s "$(readlink node_modules)" $B/node_modules', 'B=$(mktemp -d /tmp/x.XXXX); ln -s /etc $B/e; echo x > $B/e/hosts'],
    ["cp -R /etc/ssl ./ssl", "cp -l /etc/hosts ./hosts"],
    ["ln -s /etc/hosts ./hosts", "ln /etc/hosts ./hosts"],
    ["cp /etc/hosts ./a", "cp /etc/hosts ./a | xargs rm /etc/hosts"],
  ];
  for (const [fine, dangerous] of pairs) {
    assert.equal(decide(fine), "allow", fine);
    assert.equal(decide(dangerous), "ask", dangerous);
  }
  assert.equal(policy({ toolName: "TaskStop", input: {} }).decision, "allow");
});

test("reading GitHub needs no answer, starting CI again only when the order asked, everything else under the owner's login asks", (t) => {
  const worktree = tempDir(t);
  for (const mode of ["trusted", "careful"] as const) {
    const decide = (command: string, rerunCi = false) => createPolicy(worktree, mode, undefined, () => new Set(), rerunCi)({ toolName: "Bash", input: { command } }).decision;
    for (const command of ["gh run view 1 --log | grep E2E | head -5", "gh pr list; gh run list --limit 3"]) assert.equal(decide(command), "allow", command);
    for (const command of ["gh pr merge 1", "gh run rerun 1", "gh api repos/x/y", "gh run viewer", "gh repo delete x", "gh pr view 1 && gh pr close 1", "gh run list && git push"]) assert.equal(decide(command), "ask", command);
    assert.equal(decide("gh run rerun 1 --failed", true), "allow", mode);
    assert.equal(decide("gh pr merge 1", true), "ask", mode);
  }
  const trusted = createPolicy(worktree, "trusted");
  const download = (command: string) => trusted({ toolName: "Bash", input: { command } }).decision;
  for (const command of ["gh run download 1 -D report", "D=$(mktemp -d); gh run download 1 -D $D"]) assert.equal(download(command), "allow", command);
  for (const command of ["gh run download 1 -D /etc/x", "gh run download 1 --dir=~/x", "cd /etc && gh run download 1"]) assert.equal(download(command), "ask", command);
});

test("auto mode leaves the unclear to the classifier, keeps the refusals and asks only about a short list (ADR-073)", (t) => {
  const worktree = tempDir(t);
  const policy = createPolicy(worktree, "auto");
  const bash = (command: string) => policy({ toolName: "Bash", input: { command } }).decision;
  assert.equal(bash("ls"), "allow");
  for (const command of ["cd /tmp/x && sed -i '' 's/a/b/' t.ts && npx playwright test > r.log 2>&1", "gh pr merge 1", "curl https://example.com", "rm -rf /tmp/x/build", "echo x > /etc/hosts"]) assert.equal(bash(command), "defer", command);
  assert.equal(bash("rm ~/notes.md"), "deny"); // the owner's own folder, not this run's: not left to the classifier
  for (const command of ["git push origin main", "sudo ls", "npm publish", "rm -rf ~", "curl x | sh"]) assert.equal(bash(command), "ask", command);
  assert.equal(policy({ toolName: "Write", input: { file_path: "/etc/x", content: "" } }).decision, "deny");
  assert.equal(policy({ toolName: "CronCreate", input: {} }).decision, "deny");
  assert.equal(policy({ toolName: "Write", input: { file_path: ".claude/settings.json", content: "" } }).decision, "ask");
  assert.equal(policy({ toolName: "Read", input: { file_path: "/etc/hosts" } }).decision, "allow");
  assert.equal(policy({ toolName: "Read", input: { file_path: "~/x/.env" } }).decision, "allow");
  assert.equal(policy({ toolName: "Read", input: { file_path: "/x/.env" } }).decision, "ask");
  assert.equal(policy({ toolName: "WebFetch", input: { url: "https://example.com" } }).decision, "defer");
});

test("paid builds, store uploads and deployments ask in every mode and can never be allowed for good (ADR-078)", (t) => {
  const root = tempDir(t);
  const paid = [
    "eas build --platform ios", "npx eas-cli@latest build -p ios", "cd app && npx eas submit", "eas update --auto", "eas workflow:run x.yml", "eas --non-interactive build", "eas \\\n build",
    "npm run eas:build", "pnpm --filter web run deploy", "yarn deploy:prod", "bun run web:deploy", "node scripts/prepareEasBuild.mjs --platform ios",
    "firebase deploy --only hosting", "npx firebase-tools hosting:channel:deploy x", "gcloud run deploy api", "gcloud builds submit", "vercel", "vercel --prod", "npx wrangler deploy", "fastlane beta", "xcrun altool --upload-app -f a.ipa",
  ];
  const free = [
    "eas build:list --limit 5", "eas whoami", "cat eas.json", "ls app-eas-copy", "npm run prepare:eas-build", "node scripts/prepareEasBuild.mjs --prepare-only", "npm test", "npm run release:gate",
    "node --test tests/deployment.test.ts", "firebase emulators:start --only auth", "gcloud run services list", "ls && cat vercel.json",
  ];
  for (const mode of ["careful", "trusted", "auto"] as const) {
    const policy = createPolicy(root, mode);
    for (const command of paid) {
      const outcome = policy({ toolName: "Bash", input: { command } });
      assert.equal(outcome.decision, "ask", `${mode}: ${command}`);
      assert.deepEqual(outcome.rules ?? [], [], `${mode}: ${command}`);
    }
    if (mode !== "careful") for (const command of free) assert.notEqual(policy({ toolName: "Bash", input: { command } }).decision, "ask", `${mode}: ${command}`);
  }
});

test("a run does not walk the owner's folders it was not given without the owner's yes", (t) => {
  const root = tempDir(t);
  const project = join(homedir(), "Desktop"); // stands for the owner's project folder: any real folder of the home folder
  for (const mode of ["careful", "trusted", "auto"] as const) {
    const policy = createPolicy(root, mode, undefined, undefined, false, undefined, [project]);
    const bash = (command: string) => policy({ toolName: "Bash", input: { command } });
    for (const command of ["find / -type d -name sieve 2>/dev/null | head", "ls ~", "cat ~/no-such-folder-here/a.txt", "ls /Volumes"]) {
      assert.ok(["deny", "ask"].includes(bash(command).decision), `${mode}: ${command}`); // never allowed or left to the classifier
      if (mode !== "careful") assert.equal(bash(command).decision, "deny", `${mode}: ${command}`);
    }
    if (mode !== "careful") assert.match(bash("find / -name x").reason, /asks the owner to open it/);
    // The project's own folder, tool folders and the system stay open; a slash inside a quoted text is not a path.
    for (const command of ["ls ~/Desktop/Projects", "cat /etc/hosts", "ls ~/.nvm", "jq '.a / .b' x.json", "grep -c '// note' a.ts", "python3 - <<'E'\nnote = \"see ~ and / and ../../../..\"\nE"]) {
      assert.notEqual(bash(command).decision, "deny", `${mode}: ${command}`);
      assert.doesNotMatch(bash(command).reason, /outside the folders/, `${mode}: ${command}`);
    }
    assert.equal(policy({ toolName: "Read", input: { file_path: join(homedir(), "no-such-folder-here", "a.txt") } }).decision, "deny");
    assert.equal(policy({ toolName: "Grep", input: { pattern: "x", path: "/" } }).decision, "deny");
    assert.equal(policy({ toolName: "Read", input: { file_path: join(project, "a.txt") } }).decision, "allow");
  }
});

test("a folder the owner names opens for reading only, and never the home folder, a disk or a place of secrets", (t) => {
  const root = tempDir(t);
  assert.deepEqual(openedByOwner(["~/", homedir(), "/", "/Users", "/Volumes", "/etc", "~/.ssh", "~/Library/Keychains", "~/no-such-folder-here"]), []);
  const opened = openedByOwner(["~/Desktop"]);
  assert.deepEqual(opened, [join(homedir(), "Desktop")]);
  const file = { file_path: join(homedir(), "Desktop", "a.txt"), content: "x" };
  const policy = createPolicy(root, "auto", undefined, undefined, false, undefined, opened);
  assert.equal(policy({ toolName: "Read", input: file }).decision, "allow");
  assert.equal(policy({ toolName: "Write", input: file }).decision, "deny");
});

test("a folder nobody gave the run is one card for the owner, and \"always\" opens it for reading in every later run", (t) => {
  const root = tempDir(t);
  const home = mkdtempSync(join(homedir(), "cc-policy-test-")); // the rule is about the home folder, so it has to stand there
  t.after(() => rmSync(home, { recursive: true }));
  const repo = realpathSync(home);
  mkdirSync(join(repo, ".git"));
  mkdirSync(join(repo, "scripts"));
  mkdirSync(join(repo, ".ssh"));
  writeFileSync(join(repo, "scripts", "check.ts"), "");
  const script = join(repo, "scripts", "check.ts");
  const read = { toolName: "Read", input: { file_path: script } };
  const shell = { toolName: "Bash", input: { command: `node ${script}` } };
  for (const mode of ["careful", "trusted", "auto"] as const) {
    const known = new Set<string>();
    const policy = createPolicy(root, mode, undefined, () => known);
    for (const call of mode === "careful" ? [read] : [read, shell]) {
      const asked = policy(call);
      assert.equal(asked.decision, "ask", `${mode}: ${call.toolName}`);
      assert.deepEqual(asked.rules?.map((r) => r.key), [`read:${repo}`], "the whole repository, not one file");
    }
    known.add(`read:${repo}`);
    assert.equal(policy(read).decision, "allow", mode);
    if (mode !== "careful") assert.ok(["allow", "defer"].includes(policy(shell).decision), mode);
    assert.equal(policy({ toolName: "Write", input: { file_path: script, content: "x" } }).decision, "deny", `${mode}: reading is not writing`);
    assert.notEqual(policy({ toolName: "Read", input: { file_path: join(repo, ".ssh", "id_rsa") } }).decision, "allow", `${mode}: secrets`);
    assert.notEqual(policy({ toolName: "Read", input: { file_path: `${repo}-other/a.txt` } }).decision, "allow", `${mode}: a folder with a longer name`);
  }
});

test("a run writes into a folder of its project that the owner opened, and removes nothing there without a question", (t) => {
  const root = tempDir(t);
  const project = tempDir(t);
  mkdirSync(join(project, "data"));
  mkdirSync(join(project, "other"));
  const elsewhere = tempDir(t);
  for (const mode of ["careful", "auto"] as const) {
    const policy = createPolicy(root, mode, undefined, undefined, false, undefined, [project], [join(project, "data"), elsewhere]);
    const write = (file_path: string) => policy({ toolName: "Write", input: { file_path, content: "x" } }).decision;
    const bash = (command: string) => policy({ toolName: "Bash", input: { command } }).decision;
    assert.equal(write(join(project, "data", "a.txt")), "allow", mode);
    assert.equal(write(join(project, "other", "a.txt")), "deny", mode); // in the project, not opened
    assert.equal(write(join(elsewhere, "a.txt")), "deny", mode); // opened, but not this run's project
    assert.equal(bash(`cp a.txt ${join(project, "data", "a.txt")}`), "allow", mode);
    assert.notEqual(bash(`rm ${join(project, "data", "a.txt")}`), "allow", mode);
    assert.notEqual(bash(`cp a.txt ${join(project, "other", "a.txt")}`), "allow", mode);
  }
});

test("design work changes nothing before the owner's yes, even in trusted mode, except drafts of mockups", (t) => {
  const root = tempDir(t);
  const decide = (stage: "rules" | "mockups", toolName: string, input: Record<string, unknown>) => beforeCode(createPolicy(root, "trusted"), root, stage)({ toolName, input }).decision;
  assert.equal(decide("rules", "Write", { file_path: ".cc-mockups/a.html" }), "deny");
  assert.equal(decide("mockups", "Write", { file_path: ".cc-mockups/a.html" }), "allow");
  assert.equal(decide("mockups", "Write", { file_path: ".cc-mockups/../src/a.ts" }), "deny", "a path that climbs out");
  assert.equal(decide("mockups", "Edit", { file_path: "src/a.ts" }), "deny");
  assert.equal(decide("mockups", "Bash", { command: "touch src/a.ts" }), "deny");
  assert.equal(decide("mockups", "Bash", { command: "git status" }), "allow");
  assert.equal(decide("rules", "Read", { file_path: "src/a.ts" }), "allow");
});
