import { z } from "zod";

/** What Haiku answers about one order (ADR-078). Ids and names are checked against the app's own lists before use. */
export const sortedOrderSchema = z.object({ kind: z.enum(["task", "choose", "own"]), tasks: z.array(z.string()), title: z.string(), plugins: z.array(z.string()) });
export const pickedPluginsSchema = z.object({ plugins: z.array(z.string()) });
/** Also read for every follow-up: what it needs more, and whether it starts work that has nothing to do with this run (ADR-079). */
export const followUpSchema = z.object({ plugins: z.array(z.string()), newTopic: z.boolean() });
export const jsonSchemaOf = (schema: z.ZodType): Record<string, unknown> => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema);
  return rest;
};
