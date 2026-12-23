import { z } from "zod";

/** Stable application error codes. The UI translates them; messages are for logs and developers. */
export const errorCodes = [
  "VALIDATION",
  "NOT_FOUND",
  "CONFLICT",
  "RECOVERY_REQUIRED",
  "BACKUP_INVALID",
  "CHILDREN_RUNNING",
  "CONSUMER_UNKNOWN",
  "ALREADY_RUNNING",
  "MIGRATION_FAILED",
  "SCHEMA_TOO_NEW",
  "INVALID_TRANSITION",
  "SHUTTING_DOWN",
  "CLAUDE_UNAVAILABLE",
  "INTERNAL",
] as const;
export const errorCodeSchema = z.enum(errorCodes);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** JSON-RPC 2.0 reserved codes plus one server code; the application code travels in `data.code`. */
export const rpcErrorNumbers = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  application: -32000,
} as const;

export const rpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z
    .object({ code: errorCodeSchema, details: z.record(z.string(), z.unknown()).optional() })
    .optional(),
});
export type RpcError = z.infer<typeof rpcErrorSchema>;
