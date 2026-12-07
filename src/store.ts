import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Snapshot, SourceId } from "./types.ts";

/** Local caches can be rebuilt when a file is missing, unreadable or malformed. */
export async function readCachedJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return null;
    console.error(`${path}: unreadable cache, ignoring`, err);
    return null;
  }
}

export async function loadSnapshot(dataDir: string, id: SourceId): Promise<Snapshot | null> {
  return (await readCachedJson(join(dataDir, `${id}.json`))) as Snapshot | null;
}

export async function saveSnapshot(dataDir: string, id: SourceId, snapshot: Snapshot): Promise<void> {
  await writeAtomic(join(dataDir, `${id}.json`), JSON.stringify(snapshot));
}

/** Write to a temp file, then rename, so readers never see a partial file */
export async function writeAtomic(path: string, contents: string): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  // A crash before the rename can leave this file behind. In the web root it holds only the public page.
  const tmp = join(dir, `.${basename(path)}.${process.pid}.tmp`);
  await writeFile(tmp, contents);
  await rename(tmp, path);
}
