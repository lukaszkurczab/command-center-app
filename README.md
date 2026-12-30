# Command Center

[![check](https://github.com/lukaszkurczab/command-center-app/actions/workflows/check.yml/badge.svg)](https://github.com/lukaszkurczab/command-center-app/actions/workflows/check.yml)

A personal macOS app I built to run my own work as a solo developer. It drives the Claude Code that is already installed on the machine, asks me before anything risky, has a second agent check every result, and keeps projects, plans, notes and the calendar in one window. All data stays on the Mac.

It is a tool for one user, not a product. The interface is in Polish, because that is how I work, or in English: the language is a choice in Settings. The screenshots below show made-up projects: you can open the same view yourself with `pnpm demo:en`.

![Today: what needs me, running work, plan of the day](docs/screenshots/today.png)

## What it does

**Work for Claude, under control.** One order is one Claude Code session in its own git worktree, so my checkout is never touched. Up to four work at once: they are told what the others are doing, hear about it when two of them change the same file, and are merged one at a time. A policy hook checks every tool call before it runs, so project settings cannot widen it. File writes stay inside the worktree. In the default careful mode only plain reads and simple file changes go through, and everything else (other shell commands, the network, pushing, changes to `.git` or agent settings) waits for my answer. An approval expires after 30 minutes and an unanswered action does not run.

![An approval waiting for an answer](docs/screenshots/approval.png)

**A second pair of eyes.** When a session changed code, a separate read-only agent compares the result with the order and looks for the same root cause elsewhere. Gaps go back for a fix twice at most. After that the work is marked "has gaps" and is never merged on its own. Things only a human can check (a printout, a real device) are listed separately.

![Result review: gaps found, tests passed, the diff](docs/screenshots/review-gaps.png)

**A pipeline I can change without rebuilding.** The stages of a run (reading the order, choosing the model, instructions, plugins, title, result review, checks before merge) are edited on a diagram, globally or per project.

![The pipeline of a run](docs/screenshots/workflow.png)

**Flows of an application, tied to code.** A flow (for example sign-in) is a JSON file in the project's notes: steps, lanes, functions and the commit it was written against. The app draws it and names the steps whose code has changed since.

![A sign-in flow across the app and the API](docs/screenshots/app-flow.png)

**Project state from evidence, not from a model.** The Projects screen is computed by fixed rules from git, the plan in the notes and GitHub (through the installed `gh`): what is done, what is blocked, which decisions wait for me.

![Project state, decisions and plan progress](docs/screenshots/projects.png)

**Questions answered from my own notes.** Search covers my Obsidian vaults. A question asked in a sentence is also ranked by meaning with a local embedding model (`bge-m3`), and Claude can answer it from the sections found, naming its source notes. I measured both on the same 30 questions:

| What was measured | Result |
| --- | --- |
| Right note in the first five, words alone | 18 of 30 |
| Right note in the first five, words and meaning | 25 of 30 |
| The same with 3,300 unrelated notes added | 19 of 30, against 16 by words alone |
| Answers from Claude, all vaults searched | 20 of 30 correct, 2 misleading, no invented facts, median 6 s |

Also inside:

- a day plan built from the calendar,
- scheduled tasks,
- spoken conversation with a running session,
- coding exercises run in a QuickJS sandbox.

## How it is built

```text
apps/desktop            React + TypeScript interface
apps/desktop/src-tauri  Rust host (Tauri 2): window, supervision of the runtime, RPC relay
apps/runtime            Node process: JSON-RPC server, puts everything together
packages/contracts      Zod schemas: RPC methods, events, errors
packages/core           domain rules, no input or output
packages/infra          SQLite, backups, child processes, Claude Agent SDK, git, GitHub
```

- The interface talks to the host through Tauri, and the host talks to the runtime over stdin and stdout (JSON-RPC 2.0, one object per line). The app opens no port.
- Allowed dependencies are `desktop → contracts` and `runtime → infra → core → contracts`. A dependency check enforces them on every push.
- Facts come from code, the model only describes. Failing lines, exit codes and changed files are read by code and never left to a model. Structured model answers are validated against Zod schemas.
- Every child process runs in its own process group and is cleaned up by whoever survives: the runtime, the host, or the next start.
- SQLite with checksummed migrations and automatic backups. A damaged database is never replaced silently.

## About Claude

The app controls the locally installed Claude Code through the Agent SDK, under the login that Claude Code already has. It does not sign in, does not read or store tokens and does not ship its own copy of Claude Code. Before each run it checks the account type and sends nothing when the login has expired.

## Try it

You need Node from `.nvmrc` and pnpm 11.

```bash
pnpm install
```

```bash
pnpm demo:en
```

`pnpm demo:en` opens the real interface in English, in a browser, on a fake host with invented data; `pnpm demo` opens it in Polish. Nothing is installed, nothing leaves the machine, and no Claude or Ollama is needed. `pnpm demo:shots` retakes the screenshots above.

Building the app itself needs macOS 14.5 or newer, Xcode tools and Rust: `pnpm build:app`, then `pnpm install:app`.

## Checks

| Command | What it checks |
| --- | --- |
| `pnpm check` | types, dependency direction, unit, contract and integration tests, and the Rust host tests. Runs before every `git push` |
| `pnpm audit:layout` | the real interface in headless Chromium at three window sizes: text outside its frame, contrast, closing of tabs. In English with `pnpm audit:layout --en` |
| `pnpm test:e2e` | the packaged app |
| `pnpm check:vaults` | my project vaults, read-only: each start page has a dated state and a list of decisions waiting for me, and the state is no more than three days behind the code and the notes |

Operating notes (data on disk, environment variables, known limits) are in Polish: [docs/README.pl.md](docs/README.pl.md).

## License

No license. The source is here to be read. All rights reserved.
