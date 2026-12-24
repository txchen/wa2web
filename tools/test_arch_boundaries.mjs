import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

const forbidden = new Set([
  "window", "document", "HTMLElement", "HTMLCanvasElement", "CanvasRenderingContext2D",
  "AudioContext", "localStorage", "sessionStorage", "fetch", "requestAnimationFrame",
  "cancelAnimationFrame", "ImageBitmap", "Worker", "navigator", "location", "history",
  "HTMLImageElement", "Image", "atob", "btoa", "performance", "globalThis",
]);
for (const old of ["engine", "ui"]) {
  assert(!existsSync(join("src", old)), `Legacy directory: ${old}`);
}

// Keep literals intact for import checks, but scan code inside template substitutions.
function tokens(source) {
  const code = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[\w$]+|\S/g;
  const template = /(?:\\[\s\S]|[^`\\$]|\$(?!\{))*(?:`|\$\{)/y;
  const result = [], substitutions = [];
  let depth = 0, match;
  while ((match = code.exec(source))) {
    const word = match[0];
    if (word.startsWith("//") || word.startsWith("/*")) continue;
    if (word === "{") depth++;
    if (word === "`" || (word === "}" && --depth === substitutions.at(-1))) {
      if (word === "}") substitutions.pop();
      template.lastIndex = code.lastIndex;
      const chunk = template.exec(source)[0];
      code.lastIndex = template.lastIndex;
      if (chunk.endsWith("${")) substitutions.push(depth++);
      result.push(word + chunk);
    } else result.push(word);
  }
  return result;
}

const output = resolve("src/output");
for (const layer of ["core", "input"]) {
  const root = resolve("src", layer);
  for (const entry of readdirSync(root, { recursive:true, withFileTypes:true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    assert(!/\.(?:vue|[jt]sx)$/.test(entry.name), `${file}: UI file in ${layer}`);
    const words = tokens(readFileSync(file, "utf8"));
    for (const [i, word] of words.entries()) {
      // A save's history field (declaration or destructuring) isn't the browser global.
      const key = ["{", ",", ";"].includes(words[i-1]) && (words[i+1] === ":" ||
        (words[i+1] === "?" && words[i+2] === ":"));
      if (layer === "core" && forbidden.has(word) && !key) assert.fail(`${file}: ${word}`);
      const dynamic = words[i-1] === "(" && ["import", "require"].includes(words[i-2]);
      if (!dynamic && !["from", "import"].includes(words[i-1])) continue;
      if (dynamic) assert(/^["'`]/.test(word) && words[i+1] === ")", `${file}: nonliteral import`);
      if (!/^["'`]/.test(word)) continue;
      const spec = word.slice(1,-1);
      assert(!/^(?:react(?:-dom)?|vue|@vue)(?:\/|$)|\.vue$/.test(spec), `${file}: framework import ${spec}`);
      const target = spec.startsWith("/src/") ? resolve("." + spec) : resolve(dirname(file), spec);
      if (layer === "core") {
        assert(/^\.\.?\//.test(spec) && target.startsWith(root + sep), `${file}: ${spec}`);
      } else {
        assert(target !== output && !target.startsWith(output + sep), `${file}: ${spec}`);
      }
    }
  }
}
console.log("Architecture boundaries passed");
