import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { loadSnapshot, readCachedJson } from "../src/store.ts";

it("treats an unreadable snapshot as a cache miss", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ct-events-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "quicket.json"));
  const log = t.mock.method(console, "error", () => {});
  assert.equal(await loadSnapshot(dir, "quicket"), null);
  assert.equal(log.mock.callCount(), 1);
});

it("treats malformed Quicket cache JSON as a cache miss", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ct-events-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "quicket-algolia.json");
  await writeFile(path, "{");
  t.mock.method(console, "error", () => {});
  assert.equal(await readCachedJson(path), null);
});
