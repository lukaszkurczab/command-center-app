import type { EventSource, Repository } from "@command-center/contracts";
import { AppError } from "./errors.ts";
import type { DirectoryInspector, Services, Transaction } from "./ports.ts";

const user: EventSource = { type: "user", id: "owner" };

/** Allowed working directories. Agents may only run inside a connected repository. */
export class RepositoryService {
  readonly #services: Services;
  readonly #directories: DirectoryInspector;

  constructor(services: Services, directories: DirectoryInspector) {
    this.#services = services;
    this.#directories = directories;
  }

  list(): Repository[] {
    return this.#services.uow.run((tx) => tx.repositories.list().filter((r) => r.disconnectedAt === null));
  }

  connect(path: string): Repository {
    const { realPath, name } = this.#directories.inspectGitDirectory(path);
    const now = this.#services.clock.now();
    return this.#services.uow.run((tx) => {
      const existing = tx.repositories.findByPath(realPath);
      if (existing && existing.disconnectedAt === null) {
        throw new AppError("CONFLICT", "Directory is already connected", { id: existing.id });
      }
      let repository: Repository;
      if (existing) {
        // Keeps the identity, so history recorded before the disconnect still points at this repository.
        repository = { ...existing, name, disconnectedAt: null, updatedAt: now, version: existing.version + 1 };
        tx.repositories.update(repository);
      } else {
        repository = {
          id: this.#services.ids.next(),
          projectId: null,
          provider: "local_git",
          name,
          localPath: realPath,
          remoteUrl: null,
          externalId: null,
          defaultBranch: null,
          lastIndexedAt: null,
          lastCommitAt: null,
          createdAt: now,
          updatedAt: now,
          disconnectedAt: null,
          version: 1,
        };
        tx.repositories.insert(repository);
      }
      this.#record(tx, "repository.connected", repository, { name, localPath: realPath });
      return repository;
    });
  }

  disconnect(id: string): Repository {
    const now = this.#services.clock.now();
    return this.#services.uow.run((tx) => {
      const existing = tx.repositories.get(id);
      if (!existing || existing.disconnectedAt !== null) throw new AppError("NOT_FOUND", "Repository is not connected", { id });
      const repository = { ...existing, disconnectedAt: now, updatedAt: now, version: existing.version + 1 };
      tx.repositories.update(repository);
      this.#record(tx, "repository.disconnected", repository, { localPath: repository.localPath });
      return repository;
    });
  }

  #record(tx: Transaction, eventType: string, repository: Repository, payload: unknown): void {
    const id = this.#services.ids.next();
    tx.events.append({
      id,
      eventType,
      eventVersion: 1,
      occurredAt: repository.updatedAt,
      recordedAt: repository.updatedAt,
      source: user,
      entity: { type: "repository", id: repository.id, version: repository.version },
      projectId: repository.projectId,
      correlationId: id,
      causationId: null,
      executionId: null,
      idempotencyKey: null,
      payload,
      evidenceIds: [],
    });
  }
}
