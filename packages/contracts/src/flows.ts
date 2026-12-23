import { z } from "zod";

/** Where a step of an application's flow happens, in the order the lanes are drawn. */
export const flowLanes = ["screen", "frontend", "backend", "external"] as const;
export type FlowLane = (typeof flowLanes)[number];

const text = (max: number, about: string) => z.string().trim().min(1).max(max).describe(about);

/** One flow of an application (ADR-083), kept as `Przepływy/<name>.json` in the project's vault. Claude writes it, so the descriptions are its instructions. */
export const flowSchema = z.object({
  title: text(80, "Name of the flow"),
  summary: text(600, "What the user achieves and how, in two or three plain sentences"),
  commits: z.array(z.object({
    repo: text(120, "Name of the repository folder"),
    hash: z.string().regex(/^[0-9a-f]{7,40}$/).describe("Output of `git rev-parse HEAD` in that folder"),
  })).max(20).describe("The version of every repository you read"),
  steps: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]{1,40}$/).describe("Short unique id"),
    lane: z.enum(flowLanes).describe("screen: what the user sees and does; frontend: code in the app or browser; backend: code on our server; external: database, storage or somebody else's service"),
    name: text(60, "Short name in plain words, no function names"),
    what: text(500, "What happens here, for a reader who does not read code"),
    functions: z.array(z.object({
      name: text(120, "Name as in the code"),
      repo: text(120, "Name of the repository folder"),
      file: text(300, "Path inside the repository"),
      does: text(200, "What it does, in plain words"),
    })).max(12).describe("Functions, components or endpoints that do this step; empty for an external service"),
    risks: z.array(z.object({
      problem: text(200, "What can go wrong here"),
      effect: text(200, "What the user sees then"),
      handled: text(200, "How the code deals with it").nullable().describe("How the code deals with it; null when it does not"),
    })).max(8).describe("Only what the code shows, no general advice"),
  })).min(1).max(40).describe("In the order they happen"),
  links: z.array(z.object({
    from: z.string().describe("Id of a step"), to: z.string().describe("Id of a step"),
    data: text(120, "Data that is passed, in plain words, for example: e-mail i hasło"),
    when: text(60, "Condition").nullable().describe("When the flow goes this way, for example: złe hasło; null when always"),
  })).max(100).describe("How data moves between steps, failures and answers included"),
}).superRefine(({ steps, links }, context) => {
  const ids = new Set(steps.map((s) => s.id));
  if (ids.size < steps.length) context.addIssue({ code: "custom", path: ["steps"], message: "step ids repeat" });
  links.forEach((link, i) => {
    if (!ids.has(link.from) || !ids.has(link.to)) context.addIssue({ code: "custom", path: ["links", i], message: `no such step: ${link.from} → ${link.to}` });
  });
});
export type Flow = z.infer<typeof flowSchema>;
/** The format as told to Claude, so the instruction and the check above cannot drift apart. */
export const flowFormat = (): string => JSON.stringify(z.toJSONSchema(flowSchema));

export const flowFilesSchema = z.object({
  /** Where new flows of this project are written. */
  folder: z.string(),
  flows: z.array(z.object({
    /** File name without the extension. */
    id: z.string(),
    savedAt: z.number(),
    /** Null when the file does not hold a flow; `problem` says why. */
    flow: flowSchema.nullable(),
    problem: z.string().nullable(),
    /** Files of the flow changed since Claude read them, or not in the repository at all; null when it cannot be told. */
    changed: z.array(z.string()).nullable(),
  })),
});
export type FlowFiles = z.infer<typeof flowFilesSchema>;
