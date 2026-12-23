/** Refuse to ship a program/text mix the browser would reject mid-route. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { checkSceneManifest } from "./scene_manifest.mjs";

const root=new URL("../public/data/",import.meta.url);
export const manifest=JSON.parse(readFileSync(new URL("manifest.json",root)));
const paths=checkSceneManifest(manifest);
assert.deepEqual(readdirSync(new URL("scripts/",root)),["root"]);
for (const dir of ["scripts/root/","scenario/"]) {
  assert.deepEqual(readdirSync(new URL(dir,root)).sort(),
    paths.filter(p=>p.startsWith(dir)).map(p=>p.slice(dir.length)));
}
const failed=[];
for (const path of paths) {
  const data=readFileSync(new URL(path,root));
  if (manifest.integrity[path]!=="sha256-"+createHash("sha256").update(data).digest("base64")) failed.push(path);
}
assert.deepEqual(failed,[],"数据和清单版本不符，请检查剧本和场景文件。涉及 "+failed.slice(0,5).join(", "));
console.log("Verified SHA-256 for",paths.length,"text and program files");
