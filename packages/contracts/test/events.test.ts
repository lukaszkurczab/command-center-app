import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { EventRegistry, UnknownEventError } from "../src/index.ts";

const registry = new EventRegistry({
  "thing.renamed": {
    versions: { 1: z.object({ name: z.string() }), 2: z.object({ from: z.string().nullable(), to: z.string() }) },
    upcasters: { 1: (p) => ({ from: null, to: (p as { name: string }).name }) },
  },
});

test("stored events of an old version are upcast on read", () => {
  assert.deepEqual(registry.read("thing.renamed", 1, { name: "a" }), { eventVersion: 2, payload: { from: null, to: "a" } });
  assert.deepEqual(registry.read("thing.renamed", 2, { from: "a", to: "b" }).payload, { from: "a", to: "b" });
});

test("only the current version with a valid payload may be written", () => {
  assert.throws(() => registry.validateNew("thing.renamed", 1, { name: "a" }), UnknownEventError);
  assert.throws(() => registry.validateNew("thing.renamed", 2, { to: 1 }), z.ZodError);
  assert.throws(() => registry.validateNew("toString", 1, {}), UnknownEventError);
});
