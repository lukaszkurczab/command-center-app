import { z } from "zod";

/** A read-only picture of a project: its notes in the Obsidian vault and the state of its repositories (ADR-037). */
export const projectTaskSchema = z.object({
  id: z.string(), title: z.string(), stage: z.string(), note: z.string(),
  /** The task's own description from the vault, if it has one. */
  details: z.string().nullable(),
});
export const projectDecisionSchema = z.object({ id: z.string(), question: z.string(), recommendation: z.string(), blocks: z.string() });
export const projectRepoSchema = z.object({
  name: z.string(), path: z.string(), branch: z.string(), uncommitted: z.number().int(),
  /** Commits not on the remote; null when the branch has no upstream. */
  unpushed: z.number().int().nullable(),
  commits: z.array(z.object({ hash: z.string(), at: z.number(), subject: z.string() })),
});
export const projectSchema = z.object({
  name: z.string(), vaultPath: z.string(),
  state: z.object({ heading: z.string(), text: z.string(), source: z.string() }).nullable(),
  /** Only for projects that keep a structured plan (`program.json`). */
  plan: z.object({
    updated: z.string(),
    stages: z.array(z.object({ id: z.string(), name: z.string(), done: z.number().int(), total: z.number().int(), active: z.number().int() })),
    decisions: z.array(projectDecisionSchema),
    blockers: z.array(z.object({ id: z.string(), text: z.string(), who: z.string() })),
    active: z.array(projectTaskSchema), next: z.array(projectTaskSchema),
  }).nullable(),
  /** What the start page lists under "Czeka na właściciela"; empty when the plan file holds the decisions. */
  waiting: z.array(z.string()),
  deviceChecks: z.array(z.string()),
  /** Ready orders for Claude that belong to this project; they come from the owner's file, never from this source. */
  jobs: z.array(z.object({ title: z.string(), about: z.string(), prompt: z.string() })),
  repos: z.array(projectRepoSchema),
  problems: z.array(z.string()),
});
export type Project = z.infer<typeof projectSchema>;
export type ProjectTask = z.infer<typeof projectTaskSchema>;

/** Open pull requests and the latest CI result of every workflow on the default branch, read with the owner's `gh`. */
export const projectGithubSchema = z.array(z.object({
  name: z.string(),
  /** Why GitHub could not be read for this repository; null when it could. */
  problem: z.string().nullable(),
  /** When `prs` and `ci` were read. With a `problem` they are what was last known, not the present; null when nothing was ever read. */
  fetchedAt: z.number().int().nullable(),
  prs: z.array(z.object({
    number: z.number().int(), title: z.string(), url: z.string(), draft: z.boolean(),
    review: z.enum(["approved", "changes_requested", "waiting"]),
    checks: z.enum(["ok", "failed", "running", "none"]),
    /** The commit the checks and the review are about; a merge is refused when the branch has moved on. */
    headSha: z.string(),
  })),
  ci: z.array(z.object({ workflow: z.string(), url: z.string(), status: z.enum(["ok", "failed", "running"]), sha: z.string(), runId: z.number().int(), createdAt: z.number().int() })),
}));
export type ProjectGithub = z.infer<typeof projectGithubSchema>;
/** The newest build of the project's mobile app for every platform and profile, read with the owner's `eas`. */
export const projectBuildsSchema = z.object({
  problem: z.string().nullable(),
  builds: z.array(z.object({
    platform: z.enum(["ios", "android"]), profile: z.string(), store: z.boolean(), version: z.string(),
    status: z.enum(["ok", "failed", "running"]), createdAt: z.number().int(),
    /** After this Expo deletes the file. */
    expiresAt: z.number().int().nullable(),
  })),
});
export type ProjectBuilds = z.infer<typeof projectBuildsSchema>;
/** Every project's GitHub state from the last read in the background. */
export const projectsGithubSchema = z.array(z.object({ name: z.string(), repos: projectGithubSchema }));
export type ProjectsGithub = z.infer<typeof projectsGithubSchema>;
