/** full audit: standing probes → acceptance checkpoint. */
import { execSync } from "node:child_process";

const base = process.env.BASE ?? "http://localhost:4174/";
const run = (cmd) => {
  try {
    return execSync(cmd, {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf-8",
      env: { ...process.env, BASE: base },
    });
  } catch (e) {
    return e?.stdout ?? String(e);
  }
};

const sweep = run("node tools/sweep.mjs");
const sweepOk = sweep.includes("sweep clean");
const accept = run("node tools/accept.mjs");
const acceptOk = accept.includes("accept done");
console.log(
  `audit: sweep ${sweepOk ? "PASS" : "FAIL"} | accept ${acceptOk ? "PASS" : "FAIL"}`,
);
process.exit(sweepOk && acceptOk ? 0 : 1);
