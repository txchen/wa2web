import { afterEach, expect, test, vi } from "vite-plus/test";
import { ensurePackServiceWorker } from "../src/output/io/packReader";

const scope = "https://example.test/g/wa2/";
const scriptURL = scope + "pack-sw.js";

afterEach(() => vi.unstubAllGlobals());

test("only the active pack worker for this deployment can control boot", async () => {
  const active = { scriptURL, postMessage: vi.fn() };
  const registration = { scope, active };
  const workers = Object.assign(new EventTarget(), {
    register: vi.fn(async () => registration),
    controller: { scriptURL: "https://example.test/sw.js" },
  });
  vi.stubGlobal("document", { baseURI: scope + "index.html" });
  vi.stubGlobal("navigator", { serviceWorker: workers });
  const ready = () => ensurePackServiceWorker("./pack-sw.js", 5);
  expect(await ready()).toBe(false);
  expect(workers.register).toHaveBeenCalledWith(scriptURL, { scope });
  workers.controller = { scriptURL };
  expect(await ready()).toBe(false);
  workers.controller = active;
  registration.scope = "https://example.test/";
  expect(await ready()).toBe(false);
  registration.scope = scope;
  expect(await ready()).toBe(true);
  workers.controller = { scriptURL: "https://example.test/sw.js" };
  active.postMessage.mockImplementation(() => {
    workers.dispatchEvent(new Event("controllerchange"));
    workers.controller = active;
    workers.dispatchEvent(new Event("controllerchange"));
  });
  expect(await ready()).toBe(true);
});
