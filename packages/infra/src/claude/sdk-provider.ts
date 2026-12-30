import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import {
  type CanUseTool, type HookCallback, type McpServerConfig, type Options, type Query, query, type SDKMessage, type SDKUserMessage, type SpawnedProcess, createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { maxStartedTasks } from "@command-center/contracts";
import { connectorServer } from "@command-center/core";
import type {
  ClassifyRequest, ClaudeEvent, ClaudeProvider, ClaudeSession, ClaudeSessionRequest, Connector, Preflight, QuotaSnapshot,
} from "@command-center/core";
import type { ChildProcesses } from "../process/child-processes.ts";
import { disallowedTools, resultTool } from "./policy.ts";
import { resultTypes } from "./results.ts";
import { browserKeys, Screen, type Shot } from "./screen.ts";

const probeTimeoutMs = 25_000;
const connectorsTimeoutMs = 8_000;
const maxTurns = 60;
/** The cheapest model that sorted the owner's orders as well as a dearer one (ADR-078). */
const classifierModel = "claude-haiku-5-5";
const stderrTail = 2_000;

/** Push-based queue: the streaming input of one session. Streaming input is what enables interrupt() and canUseTool. */
class Input implements AsyncIterable<SDKUserMessage> {
  readonly #queue: SDKUserMessage[] = [];
  #wake: (() => void) | undefined;
  #done = false;
  /** Sent during the turn and not yet repeated by Claude Code, which it does once it hands a message to the model. */
  readonly unread = new Map<string, string>();

  get done(): boolean {
    return this.#done;
  }
  send(text: string, during = false): void {
    const uuid = randomUUID();
    if (during) this.unread.set(uuid, text);
    this.#queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, uuid });
    this.#wake?.();
  }
  end(): void {
    this.#done = true;
    this.#wake?.();
  }
  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    for (;;) {
      while (this.#queue.length) yield this.#queue.shift()!;
      if (this.#done) return;
      await new Promise<void>((resolve) => (this.#wake = resolve));
    }
  }
}

/**
 * Claude Code through the Agent SDK, driving the owner's own installed and unmodified `claude` on their
 * subscription (ADR-016). Never logs in, never reads credentials, and never sets a token or API key.
 */
export class SdkClaudeProvider implements ClaudeProvider {
  readonly #children: ChildProcesses;
  #version: string | null = null;

  readonly #log: (message: string, fields: Record<string, unknown>) => void;

  readonly #screen: Screen;

  constructor(children: ChildProcesses, log: (message: string, fields: Record<string, unknown>) => void = () => {}, screen = new Screen(children)) {
    this.#children = children;
    this.#screen = screen;
    this.#log = log;
  }

  /** The billing guard of ADR-026: Claude Code falls back to a paid Console account when the login expired. */
  async preflight(claudePath: string, cwd: string): Promise<Preflight> {
    let usage: UsageProbe;
    try {
      usage = await this.#probe(claudePath, cwd);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/ENOENT|not found|no such file/i.test(message)) return { ok: false, reason: "not_installed", message: "Claude Code was not found at the configured path" };
      return { ok: false, reason: "check_failed", message: `Claude Code did not answer the check: ${message.slice(0, 200)}` };
    }
    if (typeof usage.subscription_type !== "string" || usage.rate_limits_available !== true) {
      return {
        ok: false, reason: "no_subscription",
        message: "Claude Code is not signed in with a subscription. Run `claude` in a terminal and sign in with /login; nothing was sent.",
      };
    }
    return { ok: true, subscriptionType: usage.subscription_type, version: this.#version };
  }

  async quota(claudePath: string, cwd: string): Promise<QuotaSnapshot | null> {
    const usage = await this.#probe(claudePath, cwd);
    if (usage.rate_limits_available !== true) return null;
    if (!usage.rate_limits?.five_hour && !usage.rate_limits?.seven_day) this.#log("claude usage without limit windows", { rateLimits: usage.rate_limits ? "empty" : "missing" });
    const window = (w: UsageWindow | null | undefined) =>
      w && typeof (w.utilization_precise ?? w.utilization) === "number"
        ? { percent: Math.min(100, Math.max(0, w.utilization_precise ?? w.utilization!)), resetsAt: w.resets_at ? Date.parse(w.resets_at) || null : null }
        : null;
    return {
      measuredAt: Date.now(), subscriptionType: typeof usage.subscription_type === "string" ? usage.subscription_type : null,
      fiveHour: window(usage.rate_limits?.five_hour), sevenDay: window(usage.rate_limits?.seven_day),
    };
  }

  async classify(claudePath: string, { system, prompt, schema }: ClassifyRequest, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    const started = Date.now();
    // Away from any project, so nothing of one gets into the question.
    const q = query({ prompt, options: {
      ...this.#base(claudePath, tmpdir(), classifierModel), settingSources: [], systemPrompt: system, tools: [], persistSession: false, maxTurns: 3, effort: "low",
      outputFormat: { type: "json_schema", schema },
    } });
    let stop = () => {};
    const stopped = new Promise<never>((_, reject) => signal.addEventListener("abort", (stop = () => reject(new Error("no answer in time"))), { once: true }));
    const answer = async () => {
      for await (const message of q) {
        if (message.type !== "result") continue;
        this.#log("claude classify", { ms: Date.now() - started, inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens, ok: message.subtype === "success" && !message.is_error });
        if (message.subtype !== "success" || message.is_error || message.structured_output === undefined) throw new Error(message.subtype === "success" ? message.result.slice(0, 200) || "no answer" : message.subtype);
        return message.structured_output;
      }
      throw new Error("no answer");
    };
    try {
      return await Promise.race([answer(), stopped]);
    } finally {
      signal.removeEventListener("abort", stop);
      q.close();
    }
  }

  /** The only place where the account's connectors are let in, and nothing is asked there: Claude Code just lists them. */
  async connectors(claudePath: string): Promise<Connector[]> {
    const input = new Input(); // never gets a message
    const q = query({ prompt: input, options: { ...this.#base(claudePath, tmpdir(), "haiku"), settingSources: [], strictMcpConfig: false } });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + connectorsTimeoutMs;
    const list = async () => {
      for (;;) {
        const account = (await q.mcpServerStatus()).filter((s) => s.source === "claudeai");
        // They appear and connect one by one; without any, the wait tells an empty account from a slow one.
        if ((account.length > 0 && account.every((s) => s.status !== "pending")) || Date.now() > deadline) return account;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    };
    try {
      const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), connectorsTimeoutMs + 2_000)));
      return (await Promise.race([list(), timeout])).map((s) => ({
        name: s.name.replace(/^claude\.ai /, ""), connected: s.status === "connected", config: (s.config ?? {}) as unknown as Record<string, unknown>,
        // A tool that does not say it only reads is taken to change things.
        tools: (s.tools ?? []).map((t) => ({ name: t.name, readOnly: t.annotations?.readOnly === true })),
      }));
    } finally {
      clearTimeout(timer);
      input.end();
      q.close();
    }
  }

  open(request: ClaudeSessionRequest): ClaudeSession {
    const input = new Input();
    input.send(request.prompt);
    const stderr: string[] = [];
    const screen = this.#screen;
    screen.hold();
    let held = true;
    const q = query({
      prompt: input,
      options: {
        ...this.#base(request.claudePath, request.cwd, request.model),
        ...(request.resume ? { resume: request.resume } : {}),
        permissionMode: request.auto ? "auto" : "default",
        ...(request.auto ? { settings: { claudeMdExcludes: [`${homedir()}/.claude/CLAUDE.md`], autoMode: { environment: autoEnvironment(request) } } } : {}),
        // The default prompt of Claude Code, plus what is special about a run here (ADR-033).
        systemPrompt: { type: "preset", preset: "claude_code", append: [request.guidance, request.workspace && workspaceGuidance(request.workspace)].filter(Boolean).join("\n") },
        maxTurns,
        extraArgs: { "replay-user-messages": null }, // tells when a message was read, see `Input.unread`
        ...(request.plugins.length > 0 ? { plugins: request.plugins.map((path) => ({ type: "local" as const, path })) } : {}),
        includePartialMessages: false,
        stderr: (text) => {
          stderr.push(text);
          if (stderr.length > 50) stderr.shift();
        },
        // `strictMcpConfig` keeps out everything not named here: the app's own tools and the connectors this run was given (ADR-079).
        mcpServers: request.answer ? {} : { ...Object.fromEntries(request.connectors.map((c) => [connectorServer(c), c.config as unknown as McpServerConfig])), command_center: appTools(request, screen) },
        canUseTool: canUseTool(request),
        hooks: { PreToolUse: [{ hooks: [preToolUse(request)] }] },
        // The project's settings stay out: their hooks run commands, and the work under check may have changed them.
        ...(request.answer ? { tools: ["Read", "Grep", "Glob"], settingSources: [], persistSession: false, maxTurns: 120, outputFormat: { type: "json_schema" as const, schema: request.answer } } : {}),
      },
    });
    const events = this.#events(q, input, stderr);
    return {
      events,
      send: (text) => {
        if (input.done) return false;
        input.send(text, true);
        return true;
      },
      unread: () => [...input.unread.values()],
      interrupt: async () => {
        await q.interrupt();
      },
      close: () => {
        input.end();
        if (held) screen.release(request.cwd);
        held = false;
        try {
          q.close();
        } catch {
          // already closed
        }
      },
    };
  }

  /** The guards of ADR-026 and blueprint 7.1, applied to every session and every probe. */
  #base(claudePath: string, cwd: string, model: string): Options {
    return {
      pathToClaudeCodeExecutable: claudePath,
      cwd,
      model,
      // Explicit allowlist: the child gets nothing else, so no key or token can leak in from the parent (blueprint 9.5).
      env: { HOME: homedir(), USER: process.env["USER"] ?? "", LOGNAME: process.env["LOGNAME"] ?? "", LANG: process.env["LANG"] ?? "en_US.UTF-8",
        TMPDIR: process.env["TMPDIR"] ?? "/tmp", SHELL: "/bin/zsh", TERM: "dumb",
        PATH: [dirname(claudePath), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":") },
      settingSources: ["project"],
      // Without this the owner's private global CLAUDE.md, with its standing permissions to merge and push, reaches the agent (S2).
      settings: { claudeMdExcludes: [`${homedir()}/.claude/CLAUDE.md`] },
      settingsDelivery: "initialize", // over stdin, not on the command line where other users of the Mac could read it
      // Without this the claude.ai connectors of the account, Gmail included, attach to the session (S2).
      strictMcpConfig: true,
      disallowedTools,
      spawnClaudeCodeProcess: (options) =>
        // Started with three pipes, so stdin and stdout exist.
        this.#children.start({
          label: "claude", command: options.command, args: options.args, ...(options.cwd ? { cwd: options.cwd } : {}),
          env: Object.fromEntries(Object.entries(options.env).filter((e): e is [string, string] => typeof e[1] === "string")),
        }) as unknown as SpawnedProcess,
    };
  }

  /** Asks for the usage and the account without sending a prompt, so it costs no tokens. */
  async #probe(claudePath: string, cwd: string): Promise<UsageProbe> {
    const input = new Input(); // never gets a message
    const q = query({ prompt: input, options: this.#base(claudePath, cwd, "haiku") });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const usage = q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
      const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), probeTimeoutMs)));
      return (await Promise.race([usage, timeout])) as UsageProbe;
    } finally {
      clearTimeout(timer);
      input.end();
      q.close();
    }
  }

  async *#events(q: Query, input: Input, stderr: string[]): AsyncGenerator<ClaudeEvent> {
    const seen = new Set<string>();
    const tools = new Map<string, string>();
    const earlier = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, durationMs: 0 };
    try {
      for await (const message of q) {
        for (const entry of diagnostics(message, tools)) this.#log(entry.message, entry.fields);
        if (message.type === "user" && message.uuid) input.unread.delete(message.uuid);
        for (const event of this.#normalize(message, seen)) {
          if (event.type !== "result") {
            yield event;
            continue;
          }
          // A message that came as Claude was finishing gets an answer of its own, with a result of its own: the turn ends there.
          if (event.ok && input.unread.size > 0) {
            earlier.inputTokens += event.usage.inputTokens;
            earlier.outputTokens += event.usage.outputTokens;
            earlier.cachedInputTokens += event.usage.cachedInputTokens;
            earlier.durationMs += event.durationMs;
            continue;
          }
          input.end(); // before the event is handled, so nothing more is taken in
          yield {
            ...event, durationMs: event.durationMs + earlier.durationMs,
            usage: {
              inputTokens: event.usage.inputTokens + earlier.inputTokens, outputTokens: event.usage.outputTokens + earlier.outputTokens,
              cachedInputTokens: event.usage.cachedInputTokens + earlier.cachedInputTokens,
            },
          };
          return;
        }
      }
    } catch (error) {
      const tail = stderr.join("").slice(-stderrTail).trim();
      throw new Error(`${error instanceof Error ? error.message : String(error)}${tail ? `: ${tail}` : ""}`, { cause: error });
    }
  }

  *#normalize(message: SDKMessage, seen: Set<string>): Generator<ClaudeEvent> {
    const m = message as unknown as Record<string, any>;
    switch (m["type"]) {
      case "system":
        if (m["subtype"] === "init") {
          this.#version = typeof m["claude_code_version"] === "string" ? m["claude_code_version"] : this.#version;
          yield { type: "init", sessionId: String(m["session_id"]), version: this.#version };
        } else if (m["subtype"] === "api_retry" && m["usage_limit"]) {
          const resets = Number(m["usage_limit"].resets_at);
          yield { type: "limit", resetsAt: resets > 0 ? resets * 1000 : null, limitType: m["usage_limit"].rate_limit_type ?? null };
        }
        return;
      case "rate_limit_event": {
        const info = m["rate_limit_info"] ?? {};
        if (typeof info.status === "string" && info.status !== "allowed" && info.status !== "allowed_warning") {
          yield { type: "limit", resetsAt: Number(info.resetsAt) > 0 ? Number(info.resetsAt) * 1000 : null, limitType: info.rateLimitType ?? null };
        }
        return;
      }
      case "assistant": {
        // One answer arrives as several messages (one per block) that all carry the same usage: count it once.
        const id = String(m["message"]?.id ?? "");
        const u = m["message"]?.usage;
        if (id !== "" && u && !seen.has(id)) {
          seen.add(id);
          yield {
            type: "usage", messageId: id,
            usage: {
              inputTokens: Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0),
              outputTokens: Number(u.output_tokens ?? 0), cachedInputTokens: Number(u.cache_read_input_tokens ?? 0),
            },
          };
        }
        for (const block of m["message"]?.content ?? []) {
          if (block.type === "text" && block.text?.trim()) yield { type: "assistant_text", text: block.text };
          else if (block.type === "tool_use") yield { type: "tool_call", toolUseId: String(block.id), toolName: String(block.name), input: block.input };
        }
        return;
      }
      case "user":
        for (const block of Array.isArray(m["message"]?.content) ? m["message"].content : []) {
          if (block.type === "tool_result") {
            const text = typeof block.content === "string" ? block.content : (block.content ?? []).map((c: { text?: string }) => c.text ?? "").join("\n");
            yield { type: "tool_result", toolUseId: String(block.tool_use_id), status: block.is_error ? "error" : "ok", text };
          }
        }
        return;
      case "result": {
        // On resume Claude Code first answers for a background task the last turn left behind. That result is not the
        // answer to the owner's message: ending on it would close the session before the message is read.
        if (m["origin"]?.kind === "task-notification") return;
        const text = String(m["result"] ?? (Array.isArray(m["errors"]) ? m["errors"].join("\n") : ""));
        const u = m["usage"] ?? {};
        yield {
          type: "result",
          ok: m["subtype"] === "success" && !m["is_error"],
          // S2: an interrupted turn is `error_during_execution`; `terminal_reason` tells it from a crash.
          interrupted: m["subtype"] === "error_during_execution" && /^aborted/.test(String(m["terminal_reason"] ?? "")),
          // S2: a failed login arrives as `success` with `is_error: true`.
          authFailed: Boolean(m["is_error"]) && /log ?in|authenticat|api key|credit balance|401|unauthorized/i.test(text),
          maxTurns: m["subtype"] === "error_max_turns",
          text,
          usage: {
            inputTokens: Number(u.input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0),
            outputTokens: Number(u.output_tokens ?? 0),
            cachedInputTokens: Number(u.cache_read_input_tokens ?? 0),
          },
          totalCostMicros: Math.round(Number(m["total_cost_usd"] ?? 0) * 1e6),
          durationMs: Number(m["duration_ms"] ?? 0),
          ...(m["structured_output"] === undefined ? {} : { output: m["structured_output"] }),
        };
      }
    }
  }
}

/** What goes to the log about limits and failed tools: kinds and times, never the content of a call or its output. */
export function diagnostics(message: unknown, tools: Map<string, string>): { message: string; fields: Record<string, unknown> }[] {
  const m = message as Record<string, any>;
  const at = (seconds: unknown) => (Number(seconds) > 0 ? new Date(Number(seconds) * 1000).toISOString() : null);
  if (m["type"] === "rate_limit_event") {
    const info = m["rate_limit_info"] ?? {};
    return [{ message: "claude rate limit event", fields: { status: info.status, limitType: info.rateLimitType ?? null, resetsAt: at(info.resetsAt), utilization: info.utilization ?? null } }];
  }
  if (m["type"] === "system" && m["subtype"] === "api_retry") {
    return [{ message: "claude api retry", fields: { limitType: m["usage_limit"]?.rate_limit_type ?? null, resetsAt: at(m["usage_limit"]?.resets_at) } }];
  }
  const blocks: any[] = Array.isArray(m["message"]?.content) ? m["message"].content : [];
  for (const block of blocks) if (block.type === "tool_use") tools.set(String(block.id), String(block.name));
  return blocks.filter((block) => block.type === "tool_result" && block.is_error)
    .map((block) => ({ message: "claude tool error", fields: { tool: tools.get(String(block.tool_use_id)) ?? "unknown" } }));
}

const workspaceGuidance = ({ project, vaultPath, folders, sources = [] }: NonNullable<ClaudeSessionRequest["workspace"]>) =>
  `This run covers the whole project ${project}. The current folder is not a repository: it holds a separate worktree of each of ${folders.join(", ")}, so run git inside one of them. The project's knowledge base (Obsidian vault) is at ${vaultPath}: read its AGENTS.md before you start. It is not a copy but the owner's real notes, so change only what the task needs and delete nothing there. A path in the task or the notes that points into the owner's project folder means the matching folder here.${sources.length > 0 ? ` The owner's own folders of this project are ${sources.join(", ")}: a file that is not in Git (data, briefs, scripts kept beside the repositories) is only there, so read it from there. Write there only a file the task says to keep there, and remove or move nothing; the app refuses a folder the owner has not opened for writing, and then you keep the file in the current folder and say so.` : ""} Look for files only in the current folder, the vault and those folders, never across the whole disk or the home folder; when the task needs a file elsewhere and you know its path, just open it: the app asks the owner by itself. Ask in chat only for a path you do not know.`;

interface UsageWindow {
  utilization?: number;
  utilization_precise?: number;
  resets_at?: string | null;
}
interface UsageProbe {
  subscription_type?: string | null;
  rate_limits_available?: boolean;
  rate_limits?: { five_hour?: UsageWindow | null; seven_day?: UsageWindow | null };
}

const shown = (shot: Shot) => ({ content: [{ type: "image" as const, data: shot.png, mimeType: "image/png" }, { type: "text" as const, text: shot.text }] });
const said = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) });
const failed = (error: unknown) => said(error instanceof Error ? error.message : String(error), true);

/** The tools the app adds (ADR-036, ADR-053). Paths are checked again here, not only by the policy. */
function appTools(request: ClaudeSessionRequest, screen: Screen) {
  return createSdkMcpServer({
    name: "command_center",
    version: "1.0.0",
    tools: [
      tool(
        "browser",
        "A headless browser to check web UI. `open` loads a URL (a local dev server or a file of this worktree), then `click` and `scroll` (`direction` up or down) at x,y of the last screenshot, `type` into the focused field, press a `key`, or `screenshot`. Every call returns a screenshot and console errors. width/height set the viewport (390x844 for a phone).",
        { action: z.enum(["open", "screenshot", "click", "type", "key", "scroll"]), url: z.string().optional(), x: z.number().optional(), y: z.number().optional(),
          text: z.string().optional(), key: z.enum(browserKeys).optional(), direction: z.enum(["up", "down"]).optional(),width: z.number().int().min(320).max(2000).optional(), height: z.number().int().min(320).max(2000).optional() },
        (args) => screen.browser(args as never, request.cwd).then((shot) => { request.onShot({ tool: "browser", ...shot }); return shown(shot); }, failed),
      ),
      tool(
        "ios_simulator",
        "The iOS Simulator: `list` devices, `boot` one, `screenshot`, `open_url` (a deep link, e.g. exp:// or the app's scheme), `launch` an installed app by bundleId, `tap` (a visible `text` or accessibility label, or x,y of the last screenshot), `type` into the focused field (ASCII only), `swipe` in a `direction`. Every call returns a screenshot.",
        { action: z.enum(["list", "boot", "screenshot", "open_url", "launch", "tap", "type", "swipe"]), url: z.string().optional(), bundleId: z.string().optional(), device: z.string().optional(),
          x: z.number().optional(), y: z.number().optional(), text: z.string().max(500).optional(), direction: z.enum(["up", "down", "left", "right"]).optional() },
        (args) => screen.ios(args as never, request.cwd).then((result) => {
          if (typeof result === "string") return said(result);
          request.onShot({ tool: "ios_simulator", ...result });
          return shown(result);
        }, failed),
      ),
      tool(
        "report_progress",
        "Shows the owner where the task stands. Send the whole list of steps each time, with their state.",
        { steps: z.array(z.object({ title: z.string(), status: z.enum(["pending", "in_progress", "done"]) })).min(1).max(20) },
        async ({ steps }) => {
          request.reportProgress(steps);
          return { content: [{ type: "text" as const, text: "ok" }] };
        },
        { alwaysLoad: true },
      ),
      tool(
        "show_result",
        `Hands a finished file to the owner: a film, a sound, a picture or a text (${resultTypes.join(", ")}). The app keeps a copy and plays it next to the conversation; every call is a new version, and the owner compares the versions of one file name. Call it for each render or draft the owner should judge, with a title that says what changed.`,
        { path: z.string().min(1).max(1_000), title: z.string().max(80) },
        async ({ path, title }) => {
          try {
            const file = isAbsolute(path) ? path : join(request.cwd, path);
            // The hook already asked the policy; this stops a call that reached the tool some other way.
            if (request.policy({ toolName: resultTool, input: { path: file } }).decision === "deny") return said(`${file} is outside the folders of this run`, true);
            return said(request.showResult(file, title));
          } catch (error) {
            return failed(error);
          }
        },
        { alwaysLoad: true },
      ),
      tool(
        "start_task",
        `Starts another task of this project in its own conversation and its own copy of the files, for a part of the work that is a different job (a text next to a film, a review by a fresh reader) or one the owner will want to steer apart from this one. It sees nothing of this conversation and none of your uncommitted files, so the prompt must say everything it needs, in the owner's language. It works at the same time as you when a place is free; its report comes back to you as the next message. At most ${maxStartedTasks} per task. Quick lookups stay with subagents.`,
        { title: z.string().trim().min(1).max(120), prompt: z.string().trim().min(1).max(20_000) },
        ({ title, prompt }) => request.startTask(title, prompt).then((text) => said(text), failed),
        { alwaysLoad: true },
      ),
      tool(
        "other_tasks",
        "What the other tasks of this app that work on the same project right now are doing: their goal, step, branch and changed files. Look before you change a shared file, and when something moved that you did not touch.",
        {},
        () => request.otherTasks().then((text) => said(text), failed),
        { alwaysLoad: true },
      ),
    ],
  });
}

/** What the classifier may treat as the owner's own, besides the folder it starts in. */
const autoEnvironment = (request: ClaudeSessionRequest) => [
  "$defaults",
  `You work for the owner in copies (git worktrees) of their own repositories under ${request.cwd}. Temporary folders you create under /tmp are yours too.`,
  ...(request.workspace ? [`The folder ${request.workspace.vaultPath} holds the owner's notes for this project; reading and updating it is part of the work.`] : []),
];

/** The permission prompt: called for what the settings do not decide by themselves. */
function canUseTool(request: ClaudeSessionRequest): CanUseTool {
  return async (toolName, input, { signal }) => {
    const call = { toolName, input };
    const outcome = request.policy(call);
    if (outcome.decision === "allow") return { behavior: "allow", updatedInput: input };
    if (outcome.decision === "deny") {
      request.onDenied(call, outcome.reason);
      return { behavior: "deny", message: outcome.reason };
    }
    const answer = await request.approve(call, outcome, signal);
    return answer.allow ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: answer.message };
  };
}

const answerTools = new Set(["Read", "Grep", "Glob", "StructuredOutput"]);

/** Sees every call, also the ones the project's own settings would allow without asking (S2). */
function preToolUse(request: ClaudeSessionRequest): HookCallback {
  return async (hook) => {
    if (hook.hook_event_name !== "PreToolUse") return {};
    const call = { toolName: hook.tool_name, input: (hook.tool_input ?? {}) as Record<string, unknown> };
    if (request.answer && !answerTools.has(hook.tool_name)) {
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "This session only reads" } };
    }
    if (hook.tool_name === "StructuredOutput") return {}; // how Claude Code hands over the answer
    const outcome = request.policy(call);
    // In the auto mode an empty answer hands the call to the classifier, so what the policy allows says so.
    if (outcome.decision === "allow") return request.auto ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: outcome.reason } } : {};
    if (outcome.decision === "defer") return {};
    if (outcome.decision === "deny") request.onDenied(call, outcome.reason);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: outcome.decision,
        permissionDecisionReason: outcome.reason,
      },
    };
  };
}
