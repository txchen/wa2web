import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Original IC archive membership, not a scene-number range.
const icScenes = [
  "1001", "1002", "1003", "1004", "1005", "1006", "1007",
  "1008", "1008_020", "1008_030", "1008_040", "1008_050",
  "1009", "1009_020", "1009_030",
  "1010", "1010_020", "1010_030", "1010_040", "1010_050", "1010_060", "1010_070",
  "1011", "1011_020", "1011_030", "1012", "1012_020", "1012_030", "1013", "catch", "LF3",
];

export function checkSceneManifest(m) {
  assert.deepEqual(Object.keys(m.scripts), ["root"]);
  const ids = new Set(m.scripts.root);
  assert.equal(m.scripts.root.length, 187);
  assert.equal(ids.size, 187);
  assert(m.scripts.root.every(id => /^\w+$/.test(id)));
  assert.deepEqual([...m.icScenes].sort(), [...icScenes].sort());
  assert(m.icScenes.every(id => ids.has(id)));
  const paths = m.scripts.root.flatMap(id => [`scripts/root/${id}.txt`, `scenario/${id}.json`]);
  assert.deepEqual(Object.keys(m.integrity).sort(), paths.sort());
  return paths;
}

export function trimSceneManifest(m) {
  m.icScenes ??= m.scripts.ic;
  m.scripts = { root: m.scripts.root };
  for (const key of Object.keys(m.integrity)) {
    if (/^scripts\/(ic|root_jp)\//.test(key)) delete m.integrity[key];
  }
  checkSceneManifest(m);
}

export async function removeLegacyScripts(dir) {
  for (const bank of ["ic", "root_jp"]) {
    await rm(join(dir, "data", "scripts", bank), { recursive: true, force: true });
  }
}

// Native extraction and older deduplicated archives supply all three banks.
export async function trimExtractedScripts(dir) {
  const data = join(dir, "data");
  const path = join(data, "manifest.json");
  const m = JSON.parse(await readFile(path, "utf8"));
  const { ic, root_jp } = m.scripts;
  trimSceneManifest(m);
  if (ic || root_jp) await writeFile(path, JSON.stringify(m));
  await removeLegacyScripts(dir);
}
