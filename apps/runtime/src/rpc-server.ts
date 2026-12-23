import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import {
  type RpcError, type RpcMethod, type RpcNotification, type RpcNotificationParams, type RpcParsedParams, type RpcResult,
  rpcErrorNumbers, rpcMethods, rpcRequestSchema,
} from "@command-center/contracts";
import { AppError, errorMessage } from "@command-center/core";
import type { Logger } from "@command-center/infra";

export type RpcHandlers = {
  [M in RpcMethod]: (params: RpcParsedParams<M>) => RpcResult<M> | Promise<RpcResult<M>>;
};

class RpcFailure extends Error {
  readonly rpcError: RpcError;
  constructor(rpcError: RpcError) {
    super(rpcError.message);
    this.rpcError = rpcError;
  }
}

/** JSON-RPC 2.0, one JSON object per line. `output` carries protocol messages only. */
export class RpcServer {
  readonly #output: Writable;
  readonly #handlers: RpcHandlers;
  readonly #logger: Logger;
  /** Handlers outside the contract; used only by the test hooks. */
  readonly extraHandlers = new Map<string, (params: unknown) => unknown>();

  constructor(output: Writable, handlers: RpcHandlers, logger: Logger) {
    this.#output = output;
    this.#handlers = handlers;
    this.#logger = logger;
  }

  listen(input: Readable, onEnd: () => void): void {
    const lines = createInterface({ input, crlfDelay: Infinity });
    lines.on("line", (line) => void this.#receive(line));
    lines.on("close", onEnd);
  }

  notify<N extends RpcNotification>(method: N, params: RpcNotificationParams<N>): void {
    this.#send({ method, params });
  }

  async call(method: string, params: unknown): Promise<unknown> {
    const startedAt = performance.now();
    try {
      const result = await this.#dispatch(method, params);
      if (method !== "preview.frame") this.#logger.debug("rpc", { method, ms: Math.round(performance.now() - startedAt) });
      return result;
    } catch (error) {
      const failure = toFailure(error);
      const unexpected = failure.rpcError.code === rpcErrorNumbers.internal;
      this.#logger[unexpected ? "error" : "info"]("rpc failed", {
        method,
        code: failure.rpcError.data?.code ?? failure.rpcError.code,
        ...(typeof failure.rpcError.data?.details?.["reason"] === "string" ? { reason: failure.rpcError.data.details["reason"] } : {}),
        ...(unexpected ? { error } : {}),
      });
      throw failure;
    }
  }

  async #receive(line: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return this.#send({ id: null, error: { code: rpcErrorNumbers.parse, message: "Parse error" } });
    }
    const request = rpcRequestSchema.safeParse(raw);
    if (!request.success) {
      return this.#send({ id: null, error: { code: rpcErrorNumbers.invalidRequest, message: "Invalid request" } });
    }
    const { id, method, params } = request.data;
    try {
      const result = await this.call(method, params ?? {});
      if (id !== undefined) this.#send({ id, result });
    } catch (error) {
      if (id !== undefined) this.#send({ id, error: toFailure(error).rpcError });
    }
  }

  async #dispatch(method: string, params: unknown): Promise<unknown> {
    const extra = this.extraHandlers.get(method);
    if (extra) return extra(params);
    if (!Object.hasOwn(rpcMethods, method)) {
      throw new RpcFailure({ code: rpcErrorNumbers.methodNotFound, message: `Method not found: ${method}` });
    }
    const name = method as RpcMethod;
    const parsed = rpcMethods[name].params.safeParse(params);
    if (!parsed.success) {
      throw new RpcFailure({
        code: rpcErrorNumbers.invalidParams,
        message: "Invalid params",
        data: { code: "VALIDATION", details: { issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) } },
      });
    }
    const handler = this.#handlers[name] as (params: unknown) => unknown;
    return rpcMethods[name].result.parse(await handler(parsed.data));
  }

  #send(message: object): void {
    if (this.#output.writable) this.#output.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
}

function toFailure(error: unknown): RpcFailure {
  if (error instanceof RpcFailure) return error;
  if (error instanceof AppError) {
    return new RpcFailure({
      code: rpcErrorNumbers.application,
      message: error.message,
      data: { code: error.code, ...(error.details ? { details: error.details } : {}) },
    });
  }
  return new RpcFailure({ code: rpcErrorNumbers.internal, message: errorMessage(error), data: { code: "INTERNAL" } });
}
