import { request } from "node:http";
import { errorMessage } from "@command-center/core";
import { z } from "zod";

const defaultPort = 11_434;
const maxResponseBytes = 16 * 1024 * 1024;
/** A cold embedding model loads first. */
const embedTimeoutMs = 60_000;

/** Ollama on the loopback address only. It turns notes into vectors for the search (ADR-095); nothing here talks to a chat model. */
export class OllamaClient {
  readonly #port: number;

  constructor(port = defaultPort) {
    this.#port = port;
  }

  /** One vector for each text. The model stays loaded for Ollama's usual five minutes. */
  async embed(model: string, input: string[]): Promise<number[][]> {
    return (await this.#call("/api/embed", z.object({ embeddings: z.array(z.array(z.number())).length(input.length) }), { model, input })).embeddings;
  }

  async #call<T>(path: string, schema: z.ZodType<T>, body: object): Promise<T> {
    const { status, text } = await this.#send(path, body);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`Ollama ${path}: HTTP ${status} without JSON`);
    }
    if (status !== 200) {
      const reason = z.object({ error: z.string() }).safeParse(json);
      throw new Error(`Ollama ${path}: HTTP ${status} ${reason.success ? reason.data.error.slice(0, 300) : ""}`.trim());
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new Error(`Ollama ${path}: unexpected response (${parsed.error.issues[0]?.path.join(".")})`);
    return parsed.data;
  }

  #send(path: string, body: object): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const lost = (error: unknown) => reject(new Error(`Ollama ${path}: ${errorMessage(error)}`, { cause: error }));
      const payload = JSON.stringify(body);
      const call = request(
        {
          host: "127.0.0.1", port: this.#port, method: "POST", path, signal: AbortSignal.timeout(embedTimeoutMs), agent: false,
          headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload) },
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
