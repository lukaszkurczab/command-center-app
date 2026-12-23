import type { HelperTask, RoutingDecision, WorkProvider } from "@command-center/contracts";

/**
 * Deterministic rules by task type (ADR-024): a model never decides where work goes. `classify` is only a
 * hint for the owner. Agent work gets its Claude rule together with the Claude integration in Stage 4.
 */
const rules: Record<HelperTask, Pick<RoutingDecision, "provider" | "rule">> = {
  summarize_context: { provider: "ollama", rule: "local_helper_task" },
  classify: { provider: "ollama", rule: "local_helper_task" },
  summarize_run: { provider: "ollama", rule: "local_helper_task" },
};

export function route(task: HelperTask, now: number): RoutingDecision {
  return { ...rules[task], decidedBy: "rule", createdAt: now };
}

export function override(provider: WorkProvider, now: number): RoutingDecision {
  return { provider, rule: "owner_override", decidedBy: "user", createdAt: now };
}
