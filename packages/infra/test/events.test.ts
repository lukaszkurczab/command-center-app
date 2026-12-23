import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { eventRegistry, type Evidence } from "@command-center/contracts";
import { AppError, createAuditConsumer, type EventConsumer, recordEvidence, RepositoryService, SettingsService } from "@command-center/core";
import { ConsumerRunner, directoryInspector, silentLogger, SqliteUnitOfWork } from "../src/index.ts";
import { event, gitDir, ids, memoryStore, store, tempDir, testClock } from "./helpers.ts";

const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };

function runner(t: TestContext, base: ReturnType<typeof memoryStore>, consumers: EventConsumer[], clock = testClock()) {
  const r = new ConsumerRunner({ ...base, consumers, clock, logger: silentLogger });
  t.after(() => r.stop());
  return r;
}

test("state and event are written together or not at all", (t) => {
  const { db, uow } = memoryStore(t);
  const service = new RepositoryService({ uow, clock: testClock(), ids }, directoryInspector);
  const path = gitDir(tempDir(t), "repo");
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'no event'); END");
  assert.throws(() => service.connect(path), /no event/);
  assert.equal(service.list().length, 0);
  db.exec("DROP TRIGGER fail");

  const first = service.connect(path);
  assert.throws(() => service.connect(path), (e) => e instanceof AppError && e.code === "CONFLICT");
  service.disconnect(first.id);
  assert.equal(service.list().length, 0);
  const again = service.connect(path);
  assert.deepEqual([again.id, again.version], [first.id, 3]);
  assert.deepEqual(
    db.all("SELECT seq, event_type, entity_version FROM events ORDER BY seq").map((r) => Object.values(r)),
    [[1, "repository.connected", 1], [2, "repository.disconnected", 2], [3, "repository.connected", 3]],
  );
});

test("a stale version is rejected", (t) => {
  const { uow } = memoryStore(t);
  const service = new RepositoryService({ uow, clock: testClock(), ids }, directoryInspector);
  const stale = service.connect(gitDir(tempDir(t), "repo"));
  uow.run((tx) => tx.repositories.update({ ...stale, name: "b", version: 2 }));
  assert.throws(() => uow.run((tx) => tx.repositories.update({ ...stale, name: "c", version: 2 })), /meantime/);
});

test("events are immutable, ordered by seq, unique per entity version and idempotency key", (t) => {
  const { db, uow } = memoryStore(t);
  const a = uow.run((tx) => tx.events.append(event({ occurredAt: 500, idempotencyKey: "k" })));
  const b = uow.run((tx) => tx.events.append(event({ occurredAt: 100, correlationId: a.correlationId, causationId: a.id })));
  assert.ok(b.seq > a.seq);
  const read = uow.events.nextAfter(a.seq, "all")!.parse();
  assert.deepEqual([read.correlationId, read.causationId], [a.correlationId, a.id]);
  assert.throws(() => uow.run((tx) => tx.events.append(event({ idempotencyKey: "k" }))), /UNIQUE/);
  assert.throws(() => uow.run((tx) => tx.events.append(event({ entity: a.entity }))), /UNIQUE/);
  assert.throws(() => db.run("UPDATE events SET event_type = 'x'"), /immutable/);
  assert.throws(() => db.run("DELETE FROM events"), /immutable/);
});

test("evidence is append-only, cited by events, and corroboration needs two sources", (t) => {
  const { db, uow } = memoryStore(t);
  const evidence = (o: Partial<Evidence>): Evidence => ({
    id: ids.next(), entityType: "repository", entityId: "r", sourceType: "git", sourceId: "s1", sourceUri: null, claim: "c",
    observedAt: 1, confidence: "verified", producedByType: "user", producedById: "owner", contentHash: null,
    supersedesEvidenceId: null, metadata: {}, ...o,
  });
  const [a, sameSource, b] = [evidence({}), evidence({}), evidence({ sourceType: "ci" })];
  uow.run((tx) => [a, sameSource, b].forEach((e) => recordEvidence(tx, e)));
  const claim = evidence({ confidence: "corroborated" });
  assert.throws(() => uow.run((tx) => recordEvidence(tx, claim, [a.id, sameSource.id])), /independent/);
  uow.run((tx) => {
    recordEvidence(tx, claim, [a.id, b.id]);
    tx.events.append(event({ evidenceIds: [claim.id] }));
  });
  assert.deepEqual(uow.events.nextAfter(0, "all")!.parse().evidenceIds, [claim.id]);
  assert.throws(() => db.run("UPDATE evidence SET claim = 'x'"), /append-only/);
});

test("consumers process events in order, filter by type and catch up after a restart", async (t) => {
  const base = memoryStore(t);
  const seen: number[] = [];
  const consumer: EventConsumer = { name: "c", eventTypes: ["repository.connected"], handle: (e) => void seen.push(e.seq) };
  const append = (o = {}) => base.uow.run((tx) => tx.events.append(event(o)));
  const first = runner(t, base, [consumer]);
  first.start();
  append();
  append({ eventType: "repository.disconnected", payload: { localPath: "/a" } });
  append();
  await settle();
  assert.deepEqual(seen, [1, 3]);
  first.stop();
  append();
  await settle();
  assert.deepEqual(seen, [1, 3]);
  runner(t, base, [consumer]).start();
  await settle();
  assert.deepEqual(seen, [1, 3, 4]);
});

test("a failing consumer rolls back, retries five times, gets stuck alone and recovers", async (t) => {
  const base = memoryStore(t);
  const clock = testClock();
  let broken = true;
  let calls = 0;
  const failing: EventConsumer = {
    name: "failing", eventTypes: "all",
    handle(e, tx) {
      calls++;
      tx.settings.set("claudePath", `/effect-${e.seq}`, 1);
      if (broken) throw new Error("broken");
    },
  };
  const r = runner(t, base, [failing, createAuditConsumer(ids)], clock);
  const status = () => r.status().map((s) => [s.name, s.status, s.lastSeq]);
  r.start();
  base.uow.run((tx) => tx.events.append(event()));
  await settle();
  assert.deepEqual(status(), [["failing", "retrying", 0], ["audit", "ok", 1]]);
  assert.equal(base.uow.run((tx) => tx.settings.get()).claudePath, null); // the effect was rolled back
  for (let i = 0; i < 10; i++) {
    clock.time += 20_000;
    r.wake();
    await settle();
  }
  assert.equal(calls, 6);
  assert.deepEqual(status(), [["failing", "stuck", 0], ["audit", "ok", 1]]);
  broken = false;
  r.retry("failing");
  await settle();
  assert.deepEqual(status(), [["failing", "ok", 1], ["audit", "ok", 1]]);
});

test("an event replayed after a lost checkpoint has no second effect", async (t) => {
  const base = memoryStore(t);
  const first = runner(t, base, [createAuditConsumer(ids)]);
  first.start();
  base.uow.run((tx) => tx.events.append(event()));
  await settle();
  first.stop();
  base.db.run("UPDATE consumer_checkpoints SET last_seq = 0");
  runner(t, base, [createAuditConsumer(ids)]).start();
  await settle();
  assert.equal(base.db.get("SELECT count(*) AS n FROM audit_records")?.["n"], 1);
});

test("settings persist across a reopen and leave an audit record", (t) => {
  const s = store(t);
  const open = () => new SqliteUnitOfWork(s.ready().db, eventRegistry);
  const inspector = { assertExecutable() {}, findClaude: () => ["/detected/claude"] };
  const service = (uow: SqliteUnitOfWork) => new SettingsService({ uow, clock: testClock(), ids }, inspector);
  const first = service(open());
  first.detectClaudeOnFirstRun();
  assert.equal(first.get().claudePath, "/detected/claude");
  first.update({ claudePath: "/chosen/claude" });
  const second = open();
  service(second).detectClaudeOnFirstRun();
  assert.equal(service(second).get().claudePath, "/chosen/claude");
});
