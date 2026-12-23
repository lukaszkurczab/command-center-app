import { request } from "node:http";
import { type ChatAnswer, type ChatRequest, errorMessage, type LocalModel, LocalModelError, type ModelInfo } from "@command-center/core";
import { z } from "zod";

const defaultPort = 11_434;
const probeTimeoutMs = 3_000;
const maxResponseBytes = 16 * 1024 * 1024;
/** A cold embedding model loads first. */
const embedTimeoutMs = 60_000;

const versionSchema = z.object({ version: z.string() });
const modelsSchema = z.object({ models: z.array(z.object({ name: z.string() })) });
const showSchema = z.object({ model_info: z.record(z.string(), z.unknown()).optional(), capabilities: z.array(z.string()).optional() });
const chatSchema = z.object({
  message: z.object({ content: z.string() }),
  done: z.literal(true),
  done_reason: z.string().optional(),
  total_duration: z.number().optional(),
  load_duration: z.number().optional(),
  prompt_eval_duration: z.number().optional(),
  eval_duration: z.number().optional(),
  prompt_eval_count: z.number().int().optional(),
  prompt_eval_cached_count: z.number().int().optional(),
  eval_count: z.number().int().optional(),
});

/** Ollama reports nanoseconds. */
const ms = (ns: number | undefined) => Math.round((ns ?? 0) / 1e6);

/**
 * Ollama on the loopback address only. `node:http` instead of `fetch`: fetch gives up after five minutes without
 * response headers, and a non-streamed answer sends them at the very end.
 */
export class OllamaClient implements LocalModel {
  /** tests/contracts/fixtures were recorded with this version. */
  readonly testedVersion = "0.40.23";
  readonly #port: number;

  constructor(port = defaultPort) {
    this.#port = port;
  }

  async version(): Promise<string> {
    return (await this.#call("GET", "/api/version", versionSchema)).version;
  }

  async listModels(): Promise<string[]> {
    return (await this.#call("GET", "/api/tags", modelsSchema)).models.map((m) => m.name);
  }

  async loadedModels(): Promise<string[]> {
    return (await this.#call("GET", "/api/ps", modelsSchema)).models.map((m) => m.name);
  }

  async describe(model: string): Promise<ModelInfo> {
    const shown = await this.#call("POST", "/api/show", showSchema, { model });
    const length = Object.entries(shown.model_info ?? {}).find(([key]) => key.endsWith(".context_length"))?.[1];
    return { name: model, contextWindow: typeof length === "number" ? length : null, capabilities: shown.capabilities ?? [] };
  }

  async unload(model: string): Promise<void> {
    await this.#call("POST", "/api/generate", z.object({ done: z.boolean() }), { model, keep_alive: 0, stream: false });
  }

  /** One vector for each text. The model stays loaded for Ollama's usual five minutes. */
  async embed(model: string, input: string[]): Promise<number[][]> {
    return (await this.#call("POST", "/api/embed", z.object({ embeddings: z.array(z.array(z.number())).length(input.length) }), { model, input }, AbortSignal.timeout(embedTimeoutMs))).embeddings;
  }

  async chat(body: ChatRequest, signal: AbortSignal): Promise<ChatAnswer> {
    const answer = await this.#call("POST", "/api/chat", chatSchema, { ...body, stream: false, keep_alive: "15m" }, signal);
    return {
      content: answer.message.content,
      timings: { loadMs: ms(answer.load_duration), promptMs: ms(answer.prompt_eval_duration), evalMs: ms(answer.eval_duration) },
      doneReason: answer.done_reason ?? null,
      usage: {
        inputTokens: answer.prompt_eval_count ?? 0,
        outputTokens: answer.eval_count ?? 0,
        cachedInputTokens: answer.prompt_eval_cached_count ?? null,
        durationMs: Math.round((answer.total_duration ?? 0) / 1e6), // nanoseconds
      },
    };
  }

  async #call<T>(method: "GET" | "POST", path: string, schema: z.ZodType<T>, body?: object, signal?: AbortSignal): Promise<T> {
    const { status, text } = await this.#send(method, path, body, signal ?? AbortSignal.timeout(probeTimeoutMs));
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new LocalModelError("failed", `Ollama ${path}: HTTP ${status} without JSON`);
    }
    if (status !== 200) {
      const reason = z.object({ error: z.string() }).safeParse(json);
      // 404 = the model was removed, 503 = the server is overloaded: in both cases the job can wait.
      const kind = status === 404 || status === 503 ? "unavailable" : "failed";
      throw new LocalModelError(kind, `Ollama ${path}: HTTP ${status} ${reason.success ? reason.data.error.slice(0, 300) : ""}`.trim());
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new LocalModelError("failed", `Ollama ${path}: unexpected response (${parsed.error.issues[0]?.path.join(".")})`);
    return parsed.data;
  }

  #send(method: string, path: string, body: object | undefined, signal: AbortSignal): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const lost = (error: unknown) => reject(new LocalModelError("unavailable", `Ollama ${path}: ${errorMessage(error)}`, { cause: error }));
      const payload = body ? JSON.stringify(body) : undefined;
      const call = request(
        {
          host: "127.0.0.1", port: this.#port, method, path, signal, agent: false,
          headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {},
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxResponseBytes) call.destroy(new Error("response is too large"));
            else chunks.push(chunk);
          });
          response.on("end", () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
          response.on("error", lost); // the connection broke in the middle of the answer
        },
      );
      call.on("error", lost);
      call.end(payload);
    });
  }
}
