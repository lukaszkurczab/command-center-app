import type { AttemptResult, LearningProgress, LearningView, TestReport } from "@command-center/contracts";
import { AppError, gradeOf, nextTask, progress, reviewOn } from "@command-center/core";
import type { SolutionRunner } from "./runner.ts";
import type { LearningStore, Session, Task } from "./store.ts";

/** One problem at a time: what to solve next, running it, help on request and writing the attempt down. */
export class Trainer {
  readonly #store: LearningStore;
  readonly #runner: SolutionRunner;
  readonly #now: () => number;

  constructor(store: LearningStore, runner: SolutionRunner, now: () => number) {
    this.#store = store;
    this.#runner = runner;
    this.#now = now;
  }

  next(skip: readonly string[] = []): LearningView {
    const { tasks, problems } = this.#store.tasks();
    const { task, upcoming } = nextTask(tasks, this.#store.attempts(), this.#now(), skip);
    if (!task) return { task: null, hints: [], hintCount: 0, code: "", attempts: [], upcoming, problems };
    return this.#view(task, this.#session(task), problems);
  }

  progress(): LearningProgress {
    return progress(this.#store.tasks().tasks, this.#store.attempts());
  }

  draft(id: string, code: string): void {
    const task = this.#task(id);
    this.#store.saveSession(id, { ...this.#session(task), code });
  }

  run(id: string, code: string): Promise<TestReport> {
    this.draft(id, code);
    return this.#runner.run(code, this.#store.suite(id)!);
  }

  /** One level more, never skipping one. */
  hint(id: string): LearningView {
    const task = this.#task(id);
    const session = this.#session(task);
    const next = { ...session, help: Math.min(session.help + 1, this.#store.hints(id).length) };
    this.#store.saveSession(id, next);
    return this.#view(task, next, []);
  }

  /** Grades by the tests and the help used; the tests run here, so the grade never rests on what the window says. */
  async finish(id: string, code: string, notes: { mistake: string; lesson: string }): Promise<AttemptResult> {
    const report = await this.run(id, code);
    const session = this.#session(this.#task(id));
    const at = this.#now();
    const grade = gradeOf(report.outcome === "passed", session.help);
    this.#store.saveAttempt({ task: id, at, grade, help: session.help, minutes: Math.max(1, Math.round((at - session.startedAt) / 60_000)), code,
      passed: report.cases.filter((c) => c.passed).length, total: this.#store.suite(id)!.cases.length, ...notes });
    this.#store.saveSession(id, null);
    return { grade, report, nextReviewOn: reviewOn(this.#store.attempts().filter((a) => a.task === id).sort((a, b) => a.at - b.at))! };
  }

  #view(task: Task, session: Session, problems: string[]): LearningView {
    const hints = this.#store.hints(task.id);
    return {
      task: { id: task.id, title: task.title, topic: task.topic, difficulty: task.difficulty, statement: task.statement, estimatedMinutes: task.estimatedMinutes },
      hints: hints.slice(0, session.help), hintCount: hints.length, code: session.code ?? task.starter,
      attempts: this.#store.attempts().filter((a) => a.task === task.id).sort((a, b) => a.at - b.at).map((a) => a.grade), upcoming: null, problems,
    };
  }

  #task(id: string): Task {
    const task = this.#store.tasks().tasks.find((t) => t.id === id);
    if (!task) throw new AppError("NOT_FOUND", "No such task", { id });
    return task;
  }

  /** The clock of an attempt starts when the task is first shown. */
  #session(task: Task): Session {
    const found = this.#store.session(task.id);
    if (found) return found;
    const session = { startedAt: this.#now(), help: 0, code: null };
    this.#store.saveSession(task.id, session);
    return session;
  }
}
