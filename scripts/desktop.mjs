import process from "node:process";
import { createServer } from "node:net";
import { readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
const { fetch, AbortSignal } = globalThis;
const here = path.dirname(fileURLToPath(import.meta.url));
const pattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*))?$/;
export function compareVersions(a, b) {
  const parse = (v) => {
    const m = pattern.exec(v);
    if (!m) throw Error("Invalid version");
    return [...m.slice(1, 4), ...(m[4]?.split(".") || [])];
  };
  const x = parse(a),
    y = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const l = x[i],
      r = y[i];
    if (l === r) continue;
    if (l === undefined || r === undefined)
      return (l === undefined ? 1 : -1) * (i === 3 ? 1 : -1);
    const ln = /^\d+$/.test(l),
      rn = /^\d+$/.test(r);
    if (ln !== rn) return ln ? -1 : 1;
    if (ln && BigInt(l) === BigInt(r)) continue;
    return ln ? (BigInt(l) > BigInt(r) ? 1 : -1) : l > r ? 1 : -1;
  }
  return 0;
}
export async function installed(home) {
  const dir = path.join(home, "versions");
  return (await readdir(dir, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && pattern.test(d.name))
    .map((d) => d.name)
    .sort((a, b) => compareVersions(b, a));
}
async function inspect(root, version, data) {
  const read = (rel) => readFile(path.join(root, rel));
  const pkg = JSON.parse(await read("package.json"));
  if (
    pkg.name !== "kindle-cards" ||
    pkg.version !== version ||
    !pattern.test(version)
  )
    throw Error("Package mismatch");
  const html = (await read("dist/index.html")).toString();
  const assets = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map(
    (m) => m[1],
  );
  if (!assets.some((f) => f.endsWith(".js"))) throw Error("Missing frontend");
  await Promise.all(
    [
      "runtime/node.exe",
      "src/lib/vault.mjs",
      "node_modules/express/package.json",
      ...assets.map((f) => "dist/" + f),
    ].map(async (rel) => {
      const info = await stat(path.join(root, rel));
      if (!info.isFile() || !info.size) throw Error("Incomplete build");
    }),
  );
  return (
    "kc-" +
    createHash("sha256")
      .update(JSON.stringify([root, data, version, html]))
      .update(await read("server.mjs"))
      .digest("hex")
      .slice(0, 32)
  );
}
const host = "127.0.0.1";
const ports = Array.from({ length: 10 }, (_, i) => 4310 + i);
async function ready(port, key, version) {
  try {
    const r = await fetch("http://" + host + ":" + port + "/api/health", {
      signal: AbortSignal.timeout(700),
      redirect: "error",
    });
    const p = await r.json();
    return (
      p.ok === true &&
      p.app === "kindle-cards" &&
      p.buildId === key &&
      p.version === version
    );
  } catch {
    return false;
  }
}
function free(port) {
  return new Promise((resolve) => {
    const s = createServer();
    s.once("error", () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}
export async function launch(root, version, data) {
  const key = await inspect(root, version, data);
  const checks = await Promise.all(ports.map((p) => ready(p, key, version)));
  const found = ports.find((_, i) => checks[i]);
  if (found) return found;
  for (const port of ports) {
    if (!(await free(port))) continue;
    const child = spawn(
      path.join(root, "runtime", "node.exe"),
      ["server.mjs", "--prod", "--port=" + port, "--build-id=" + key],
      {
        cwd: root,
        env: { ...process.env, KINDLE_CARDS_DATA_DIR: data },
        windowsHide: true,
        detached: true,
        stdio: "ignore",
      },
    );
    let failed = false;
    child.on("error", () => {
      failed = true;
    });
    child.unref();
    for (let i = 0; i < 50; i++) {
      await wait(200);
      if (await ready(port, key, version)) return port;
      if (failed || child.exitCode !== null) break;
    }
    if (!failed && child.exitCode === null) child.kill();
    throw Error("Version failed to start: " + version);
  }
  throw Error("Ports 4310-4319 are occupied");
}
export async function choose(home, start = launch) {
  const versions = await installed(home);
  const failures = [];
  for (const v of versions) {
    try {
      const port = await start(
        path.join(home, "versions", v),
        v,
        path.join(home, "library", "screenshots"),
      );
      return { port, version: v, failures };
    } catch (e) {
      failures.push(v + ": " + e.message);
    }
  }
  throw Error(failures.join("\n") || "No installed Kindle Cards version");
}
async function main() {
  const portable = process.argv.includes("--portable");
  const home = process.argv.includes("--installed")
    ? path.resolve(here, "../..")
    : path.resolve(here);
  let result;
  if (portable) {
    const { version } = JSON.parse(
      await readFile(path.join(home, "package.json")),
    );
    result = {
      version,
      port: await launch(home, version, path.join(home, "data", "screenshots")),
      failures: [],
    };
  } else result = await choose(home);
  const url = "http://" + host + ":" + result.port + "/";
  console.log(JSON.stringify({ ...result, url }));
  if (!process.argv.includes("--no-open")) {
    if (result.failures.length)
      await new Promise((resolve) =>
        execFile(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            "(New-Object -ComObject WScript.Shell).Popup('Latest build unavailable. Opening Kindle Cards " +
              result.version +
              "',8,'Kindle Cards',48)",
          ],
          { windowsHide: true },
          resolve,
        ),
      );
    await new Promise((resolve, reject) =>
      execFile(
        "rundll32.exe",
        ["url.dll,FileProtocolHandler", url],
        { windowsHide: true },
        (e) => (e ? reject(e) : resolve()),
      ),
    );
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main();
