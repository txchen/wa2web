import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { passage, hasRead, finishReading } from "../src/output/io/reading.ts";
import { Runner } from "../src/core/runner.ts";
import { newRoute } from "../src/core/flow.ts";
import { cleanText } from "../src/core/text.ts";

const data = new Map();
Object.defineProperty(globalThis,"localStorage",{value:{
  getItem:key=>data.get(key)??null,
  setItem:(key,value)=>data.set(key,value)
}});
const read=f=>readFileSync("public/data/"+f,"utf8");
let novels=0, continued=0;
let stops=0;
for(const id of JSON.parse(read("manifest.json")).scripts.root) {
  const p=JSON.parse(read("scenario/"+id+".json"));
  const tokens=read("scripts/root/"+id+".txt").split(",");
  const r=new Runner();
  r.load(id,"",p,newRoute());
  r.tokens=tokens;
  for(const [i,op] of p.ops.entries()) {
    if(op.t!=="line") continue;
    const page=p.pages?.[i];
    assert.equal(!!page?.novel,id.startsWith("5"));
    r.idx=i; r.paragraph=0;
    const parts=tokens[op.token].split("\\k").filter(item=>item.trim());
    if(!page?.novel) assert.equal(parts.length,1);
    const prefix=(page?.before??[]).map(t=>tokens[t]).join("");
    if(page?.novel) novels++;
    else if(page?.before.length) continued++;
    let shown=prefix;
    for (let part=0;part<parts.length;part++) {
      r.paragraph=part;
      const result=passage(r);
      assert.equal(r.paragraphs,parts.length);
      assert.equal(result.excerpt,cleanText(parts[part]));
      assert.equal(result.text.slice(result.start),result.excerpt,id+"/"+op.token);
      shown+=parts[part];
      assert.equal(result.text.trim(),cleanText(shown));
      if(part) stops++;
      if(page?.novel) assert(op.token<256 && parts.length<=16);
    }
  }
}
assert.equal(stops,3571);
assert.equal(novels,623);
assert.equal(continued,110);
const program=JSON.parse(read("scenario/5000.json"));
const start=program.ops.findIndex(o=>o.t==="line");
const runner=new Runner();
runner.load("5000",read("scripts/root/5000.txt"),program,newRoute(),start);
runner.restoreStop();
assert.equal(runner.step(true).kind,"line");
passage(runner);
assert(!hasRead(runner));
finishReading(runner);
assert.equal(runner.idx,start);
assert.equal(runner.paragraph,1);
assert.equal(runner.step(true).kind,"line");
assert.deepEqual(runner.sounds,[]);
assert(!hasRead(runner));
runner.paragraph=0;
assert(hasRead(runner));
function newspaper(paragraph) {
  const r=new Runner();
  r.load("5000",read("scripts/root/5000.txt"),program,newRoute(),
    program.ops.findIndex(o=>o.t==="line" && o.token===14));
  r.paragraph=paragraph;
  passage(r);
  return r;
}
finishReading(newspaper(1));
assert(!hasRead(newspaper(2)));
const other=await import("../src/output/io/reading.ts?test=reload");
assert(other.hasRead(newspaper(1)));
assert(!other.hasRead(newspaper(2)));
other.finishReading(newspaper(2));
assert(other.hasRead(newspaper(2)));
assert(!other.hasRead(newspaper(0)));
console.log("paragraph stops, continuation and per-paragraph skip", {novels,continued,stops});
