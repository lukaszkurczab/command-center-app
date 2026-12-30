import {
  emptyWorkflow, resolveStages, type SaveStage, type StageId, stageSchemas, type TryStage, type Trial, type WorkflowConfig, type WorkflowStages, type WorkflowState, tr,
} from "@command-center/contracts";
import { type PrepareSources, prepareTask } from "../claude/prepare.ts";
import { AppError } from "../errors.ts";
import type { Services, Transaction } from "../ports.ts";

const shownVersions = 50;
const stageNames = (): Record<StageId, string> => ({
  recognize: tr("Rozpoznanie zadania", "Task recognition"), model: "Model", instructions: tr("Instrukcje dla Claude’a", "Instructions for Claude"), plugins: tr("Pluginy", "Plugins"), title: tr("Tytuł", "Title"), check: tr("Sprawdzenie wyniku", "Result check"),
});

/** The course of a run as data (ADR-077). It lives in the app's database, which the agent cannot write to. */
export class WorkflowService {
  readonly #services: Services;

  constructor(services: Services) {
    this.#services = services;
  }

  get(): WorkflowState {
    return this.#services.uow.run((tx) => this.#state(tx));
  }

  stages(project: string | null): { stages: WorkflowStages; broken: StageId[] } {
    return resolveStages(this.#services.uow.run((tx) => tx.workflow.latest()?.config ?? emptyWorkflow), project);
  }

  save({ project, stage, settings, basedOn }: SaveStage): WorkflowState {
    return this.#services.uow.run((tx) => {
      const config = withStage(this.#current(tx, basedOn), project, stage, settings);
      return this.#insert(tx, config, `${stageNames()[stage]}${project ? ` (${project})` : ""}: ${settings ? tr("zmiana", "change") : tr("usunięte zmiany", "changes removed")}`);
    });
  }

  /** Version 0 is the workflow the app came with. Restoring adds a version, so nothing is ever lost. */
  restore(version: number, basedOn: number): WorkflowState {
    return this.#services.uow.run((tx) => {
      this.#current(tx, basedOn);
      const config = version === 0 ? emptyWorkflow : tx.workflow.get(version)?.config;
      if (!config) throw new AppError("NOT_FOUND", "No such version", { version });
      return this.#insert(tx, config, version === 0 ? tr("Przywrócone ustawienia domyślne", "Default settings restored") : tr(`Przywrócona wersja ${version}`, `Version ${version} restored`));
    });
  }

  #current(tx: Transaction, basedOn: number): WorkflowConfig {
    const latest = tx.workflow.latest();
    if ((latest?.version ?? 0) !== basedOn) throw new AppError("CONFLICT", "The workflow changed in the meantime", { reason: "workflow_changed" });
    return latest?.config ?? emptyWorkflow;
  }

  #insert(tx: Transaction, config: WorkflowConfig, note: string): WorkflowState {
    const now = this.#services.clock.now();
    const version = tx.workflow.insert(config, note, now);
    tx.audit.insert({
      id: this.#services.ids.next(), recordedAt: now, actorType: "user", actorId: "owner", action: "workflow.saved", entityType: "workflow",
      entityId: String(version), correlationId: null, eventSeq: null, details: { note },
    });
    return this.#state(tx);
  }

  #state(tx: Transaction): WorkflowState {
    const latest = tx.workflow.latest();
    return { version: latest?.version ?? 0, config: latest?.config ?? emptyWorkflow, versions: tx.workflow.list(shownVersions), guesses: tx.runPlans.guesses() };
  }
}

/** Keeps only what differs from the level below: the defaults for the common version, the common version for a project. */
export function withStage(config: WorkflowConfig, project: string | null, stage: StageId, settings: Record<string, unknown> | null): WorkflowConfig {
  const { [stage]: _old, ...rest } = (project === null ? config.common : config.projects[project]) ?? {};
  const without: WorkflowConfig = project === null ? { ...config, common: rest } : { ...config, projects: { ...config.projects, [project]: rest } };
  let changed: Record<string, unknown> = {};
  if (settings) {
    const parsed = stageSchemas[stage].safeParse(settings);
    if (!parsed.success) throw new AppError("VALIDATION", "Invalid stage settings", { reason: "workflow_invalid" });
    const base = resolveStages(without, project).stages[stage] as Record<string, unknown>;
    changed = Object.fromEntries(Object.entries(parsed.data).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(base[key])));
  }
  const own = Object.keys(changed).length > 0 ? { ...rest, [stage]: changed } : rest;
  if (project === null) return { ...config, common: own };
  const { [project]: _project, ...others } = config.projects;
  return { ...config, projects: Object.keys(own).length > 0 ? { ...others, [project]: own } : others };
}

export interface PastOrder { order: string; project: string | null; sources: PrepareSources }

/** What one stage would make of past orders, before and after a change that is not saved. */
export async function tryStage(config: WorkflowConfig, { project, stage, settings }: TryStage, orders: readonly PastOrder[]): Promise<Trial[]> {
  const changed = withStage(config, project, stage, settings);
  const trials: Trial[] = [];
  for (const past of orders) {
    if (project !== null && past.project !== project) continue;
    const outcome = async (tried: WorkflowConfig) => {
      const { stages } = resolveStages(tried, past.project);
      const brief = await prepareTask(past.order, past.sources, stages);
      if (brief && brief.problems.length > 0) return brief.problems[0]!;
      if (stage === "plugins") return brief?.plugins.join(", ") || tr("bez pluginów", "no plugins");
      if (stage === "title") return brief?.title ?? tr("początek polecenia", "start of the prompt");
      return brief?.task ? tr(`zadanie ${brief.task}`, `task ${brief.task}`) : brief?.open ? tr("Claude wybiera z planu", "Claude picks from the plan") : tr("idzie tak, jak napisane", "goes as written");
    };
    trials.push({ order: past.order.slice(0, 200), project: past.project, now: await outcome(config), tried: await outcome(changed) });
  }
  return trials;
}
