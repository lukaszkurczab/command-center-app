import { z } from "zod";
import { claudeModelSchema } from "./claude.ts";
import { agentGuidance } from "./guidance.ts";

/** The order in which a run goes through them. A new kind of stage needs code; everything inside one is data (ADR-077). */
export const stageIds = ["recognize", "model", "instructions", "plugins", "title", "check"] as const;
export const stageIdSchema = z.enum(stageIds);
export type StageId = z.infer<typeof stageIdSchema>;

const enabled = z.boolean();
const words = z.array(z.string().trim().min(1).max(60)).max(60);

export const stageSchemas = {
  recognize: z.object({
    enabled,
    /** Haiku reads what the rules below do not settle; without its answer they decide alone (ADR-078). */
    smart: z.boolean(),
    /** Verbs that may stand before a task id. */
    taskWords: words,
    /** A short order that starts with one of these points at the plan. */
    continueWords: words,
    /** Beginnings of words: "kolejn zada" also finds "kolejne zadanie". */
    nextPhrases: words,
    vagueWords: z.number().int().min(1).max(20),
    maxOffered: z.number().int().min(1).max(30),
  }),
  model: z.object({ enabled, default: claudeModelSchema }),
  instructions: z.object({ enabled, text: z.string().trim().min(1).max(20_000) }),
  /**
   * `smart`: Haiku adds those the task needs; one named in the order is always given. `connectors`: names of the account's
   * connectors that a run may be given at all, none by default (ADR-079).
   */
  plugins: z.object({ enabled, smart: z.boolean(), connectors: z.array(z.string().min(1).max(150)).max(50) }),
  title: z.object({ enabled, format: z.string().trim().min(1).max(100).refine((f) => f.includes("{title}") || f.includes("{id}")) }),
  /**
   * `commands` by repository path; a repository without any uses its own `check` or `test` script.
   * `review`: another Claude compares the result with the order before the run counts as done (ADR-084).
   */
  check: z.object({ enabled, review: z.boolean(), commands: z.record(z.string().max(1_000), z.array(z.string().trim().min(1).max(500)).max(5)) }),
} as const satisfies Record<StageId, z.ZodType>;
export type WorkflowStages = { [K in StageId]: z.infer<(typeof stageSchemas)[K]> };

export const defaultStages: WorkflowStages = {
  recognize: {
    enabled: true,
    smart: true,
    taskWords: ["kontynuuj", "dokończ", "skończ", "wykonaj", "zrób", "zacznij", "rozpocznij", "weź", "realizuj", "zrealizuj", "wróć do", "continue", "finish", "do", "start"],
    continueWords: ["kontynuuj", "dokończ", "continue"],
    nextPhrases: ["następn zada", "kolejn zada", "next task"],
    vagueWords: 5,
    maxOffered: 30,
  },
  model: { enabled: true, default: "sonnet" },
  instructions: { enabled: true, text: agentGuidance },
  plugins: { enabled: true, smart: true, connectors: [] },
  title: { enabled: true, format: "Zadanie {id}: {title}" },
  check: { enabled: true, review: true, commands: {} },
};

/** Only the fields the owner changed, so that a better default in a later version of the app still reaches the rest. */
const changesSchema = z.partialRecord(stageIdSchema, z.record(z.string(), z.unknown()));
export const workflowConfigSchema = z.object({ common: changesSchema, projects: z.record(z.string(), changesSchema) });
export type WorkflowConfig = z.infer<typeof workflowConfigSchema>;
export const emptyWorkflow: WorkflowConfig = { common: {}, projects: {} };

/** Defaults, then the common changes, then the project's. A stage whose stored settings no longer fit falls back to its default. */
export function resolveStages(config: WorkflowConfig, project: string | null): { stages: WorkflowStages; broken: StageId[] } {
  const own = project !== null && Object.hasOwn(config.projects, project) ? config.projects[project]! : {};
  const broken: StageId[] = [];
  const stages = Object.fromEntries(stageIds.map((id) => {
    const parsed = stageSchemas[id].safeParse({ ...defaultStages[id], ...config.common[id], ...own[id] });
    if (!parsed.success) broken.push(id);
    return [id, parsed.success ? parsed.data : defaultStages[id]];
  })) as unknown as WorkflowStages;
  return { stages, broken };
}

/** A connector of the owner's Claude account, as the Workflow screen shows it. */
export const connectorSchema = z.object({ name: z.string(), connected: z.boolean(), tools: z.number().int(), readOnly: z.number().int() });
export type ConnectorInfo = z.infer<typeof connectorSchema>;

export const workflowVersionSchema = z.object({ version: z.number().int().positive(), savedAt: z.number().int(), note: z.string() });
export type WorkflowVersion = z.infer<typeof workflowVersionSchema>;
/** How often the owner took what Haiku proposed (ADR-078). */
const hits = z.object({ accepted: z.number().int().nonnegative(), total: z.number().int().nonnegative() });
export const guessCountsSchema = z.object({ task: hits, choose: hits });
export type GuessCounts = z.infer<typeof guessCountsSchema>;
/** `version` is 0 until the first change. */
export const workflowStateSchema = z.object({ version: z.number().int().nonnegative(), config: workflowConfigSchema, versions: z.array(workflowVersionSchema), guesses: guessCountsSchema });
export type WorkflowState = z.infer<typeof workflowStateSchema>;

const change = { project: z.string().min(1).max(120).nullable(), stage: stageIdSchema, settings: z.record(z.string(), z.unknown()) };
/** `settings: null` drops the changes of this stage: back to the common version, or to the default. */
export const saveStageSchema = z.strictObject({ ...change, settings: change.settings.nullable(), basedOn: z.number().int().nonnegative() });
export type SaveStage = z.infer<typeof saveStageSchema>;
export const tryStageSchema = z.strictObject({ ...change, stage: z.enum(["recognize", "plugins", "title"]) });
export type TryStage = z.infer<typeof tryStageSchema>;
/** What a stage makes of one past order: with the saved settings and with the ones being tried. */
export const trialSchema = z.object({ order: z.string(), project: z.string().nullable(), now: z.string(), tried: z.string() });
export type Trial = z.infer<typeof trialSchema>;
