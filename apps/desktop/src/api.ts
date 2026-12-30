import {
  type HostState, hostStateSchema, type RpcMethod, type RpcNotification, type RpcNotificationParams, rpcNotifications, type RpcParams,
  type RpcResult, rpcMethods,
} from "@command-center/contracts";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export class ApiError extends Error {
  readonly code: string;
  readonly reason: string | undefined;
  constructor(code: string, message: string, reason?: string) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}

/** The host rejects with `{ code, message, details }` (CallError in supervisor.rs). */
function toApiError(error: unknown): ApiError {
  if (typeof error === "object" && error !== null && "code" in error && "message" in error) {
    const { code, message, details } = error as { code: unknown; message: unknown; details?: { reason?: unknown } | null };
    const reason = details?.reason;
    return new ApiError(String(code), String(message), typeof reason === "string" ? reason : undefined);
  }
  return new ApiError("INTERNAL", String(error));
}

export async function call<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
  const result = await invoke("rpc", { method, params }).catch((error: unknown) => {
    throw toApiError(error);
  });
  const read = rpcMethods[method].result.safeParse(result);
  if (read.success) return read.data as RpcResult<M>;
  console.error(method, read.error); // the details are for whoever repairs it, not for the screen
  throw new ApiError("BAD_RESPONSE", `${method}: ${read.error.message}`);
}

export const getHostState = async (): Promise<HostState> => hostStateSchema.parse(await invoke("host_state"));
/** A password goes straight to the host's Keychain: never through `rpc`, so never into the runtime's input or a log. */
export const storeSecret = (name: string, value: string): Promise<void> =>
  invoke<void>("secret_set", { name, value }).catch((error: unknown) => { throw toApiError(error); });
export const clearSecret = (name: string): Promise<void> => invoke("secret_clear", { name });
export const restartRuntime = (): Promise<void> => invoke("restart_runtime");

export const onHostState = (handler: (state: HostState) => void) =>
  listen("host-state", (event) => handler(hostStateSchema.parse(event.payload)));

type Handlers = { [N in RpcNotification]?: (params: RpcNotificationParams<N>) => void };

export const onRuntimeNotification = (handlers: Handlers) =>
  listen<{ method: string; params: unknown }>("runtime-notification", ({ payload }) => {
    const method = payload.method as RpcNotification;
    const handler = handlers[method] as ((params: unknown) => void) | undefined;
    if (handler) handler(rpcNotifications[method].parse(payload.params));
  });
