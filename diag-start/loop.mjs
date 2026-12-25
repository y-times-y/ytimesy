// Hidden source starts, each in a profile of its own; keeps what a stuck one was doing.
import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const DIR = import.meta.dirname, DESK = process.env.DESK;
const MINUTES = Number(process.env.MINUTES ?? 9), PAR = Number(process.env.PAR ?? 3);
const ELECTRON = join(DESK, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const server = createServer((q, r) => q.url === "/" ? r.setHeader("content-type", "text/html").end("<title>stub</title>stub") : (r.statusCode = 404, r.end("{}")));
await new Promise((d) => server.listen(0, "127.0.0.1", d));
const origin = `http://127.0.0.1:${server.address().port}`;
const sh = (f, a, ms = 90_000) => new Promise((d) => execFile(f, a, { timeout: ms, maxBuffer: 6e7 }, (e, o, x) => d(`${o}\n${x}\n${e ?? ""}`)));
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const end = Date.now() + MINUTES * 60_000;
const times = []; let n = 0, stuck = 0;
let kindA = 0, kindB = 0;
const trailOf = (dir) => { try { return readFileSync(join(dir, "trail.log"), "utf8"); } catch (e) { return String(e); } };
async function one(slot, blockIt = false) {
  const id = ++n, dir = join(DIR, `run-${slot}`), port = 24100 + slot;
  rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, "home/.codex"), { recursive: true }); mkdirSync(join(dir, "profile"), { recursive: true });
  const identity = `x.${b64({ u: "user-e2e", d: "3d01a5bb-0b16-4c5e-9432-3b06998e2895" })}.y`;
  writeFileSync(join(dir, "profile/local-chats.json"), JSON.stringify({ version: 1, device: { deviceId: "3d01a5bb-0b16-4c5e-9432-3b06998e2895", identity: `p:${Buffer.from(identity).toString("base64")}`, edgeUrl: origin, expiresAt: Date.now() + 9e8 }, keys: { anthropic: `p:${Buffer.from("sk-ant-fake").toString("base64")}` }, folders: [] }));
  const log = openSync(join(dir, "app.log"), "w"), at = Date.now();
  const env = { PATH: `${DIR}/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: join(dir, "home"), SHELL: "/bin/zsh", TMPDIR: process.env.TMPDIR, USER: "e2e", LANG: "en_US.UTF-8",
    YTIMESY_DEV_HIDE_WINDOW: "1", YTIMESY_DEV_AUTO_CONFIRM: "1", YTIMESY_DEV_AUTO_RECOVERY_FILE: join(dir, "profile/recovery-key.txt"), YTIMESY_CLAUDE_BIN: `${DIR}/bin/claude`,
    YTIMESY_LOCAL_DEVICES: "*", YTIMESY_LOCAL_FIRST: "*", YTIMESY_LOCAL_ONLY: "*", YTIMESY_LOCAL_MODEL_BASE_URL: origin, YTIMESY_DEV_CODEX_BACKEND: origin, YT_TRAIL: join(dir, "trail.log"), NODE_OPTIONS: `--require=${DIR}/trail.cjs`, ...(blockIt ? { YT_BLOCK: "1" } : {}) };
  const child = spawn(ELECTRON, [DESK, `--app-url=${origin}`, `--user-data-dir=${dir}/profile`, `--remote-debugging-port=${port}`, "--use-mock-keychain"], { stdio: ["ignore", log, log], env });
  let gone = false; child.once("exit", () => { gone = true; });
  let ok = 0, last = "", silent = 0;
  while (Date.now() - at < 45_000 && !gone) {
    const list = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch((e) => e.name);
    last = JSON.stringify(list).slice(0, 300);
    // It listens but does not answer: the fault looked for. An answer from the loading page for 14 s is the other one.
    silent = list === "TimeoutError" ? silent + 1 : 0;
    if (silent >= 3) break;
    ok = Array.isArray(list) && list.some((p) => p.url.startsWith(origin)) ? ok + 1 : 0;
    if (ok >= 2) break;
    if (Array.isArray(list) && Date.now() - at > 20_000) break;
    await delay(80);
  }
  if (ok >= 2) times.push(Date.now() - at);
  else {
    const b = silent >= 3; stuck++; if (b && !blockIt) kindB++; else if (!blockIt) kindA++;
    console.log(`#${id} ${blockIt ? "BLOCKED ON PURPOSE" : b ? "STUCK, NO ANSWER" : "stuck on its loading page"} gone=${gone} exit=${child.exitCode} ${last}`);
    if (!gone && (b || kindA <= 1)) {
      const step = async (what, f, a, ms) => { const t = Date.now(); const out = await sh(f, a, ms); console.log(`=== ${what} took ${((Date.now() - t) / 1000).toFixed(1)} s, ${out.length} characters`); return out; };
      console.log(`--- trail\n${trailOf(dir).split("\n").slice(-60).join("\n")}`);
      console.log("--- processes\n" + (await sh("ps", ["-axo", "pid=,ppid=,stat=,etime=,%cpu=,ucomm=,command="])).split("\n").filter((l) => l.trim().split(/\s+/).slice(0, 2).includes(String(child.pid))).join("\n"));
      const keep = join(DIR, `kept-${id}`); mkdirSync(keep, { recursive: true });
      const pid = String(child.pid);
      const spin = await step("spindump, this process", "sudo", ["-n", "/usr/sbin/spindump", pid, "1", "10", "-onlyTarget", "-noBinary", "-stdout"], 120_000); writeFileSync(join(keep, "spindump.txt"), spin); console.log(spin.slice(0, 60_000));
      const plain = await step("sample", "/usr/bin/sample", [pid, "1"], 150_000); writeFileSync(join(keep, "sample.txt"), plain); console.log(plain.split("Total number in stack")[0].slice(0, blockIt ? 4000 : 60_000));
      const bt = await step("lldb", "sudo", ["-n", "lldb", "-p", pid, "--batch", "-o", "thread backtrace all"], 120_000); writeFileSync(join(keep, "lldb.txt"), bt); console.log(bt.slice(0, blockIt ? 4000 : 60_000));
      if (blockIt) await step("sample -mayDie", "/usr/bin/sample", [pid, "1", "-mayDie"], 150_000);
      else writeFileSync(join(keep, "spindump-all.txt"), await step("spindump, every process", "sudo", ["-n", "/usr/sbin/spindump", pid, "1", "10", "-noBinary", "-stdout"], 150_000));
      cpSync(join(dir, "app.log"), join(keep, "app.log")); writeFileSync(join(keep, "trail.log"), trailOf(dir));
    }
  }
  if (id === 2) console.log(readFileSync(join(dir, "app.log"), "utf8").slice(0, 1500), "\n--- trail of a good start\n", trailOf(dir).slice(0, 5000));
  if (!gone) { child.kill("SIGKILL"); for (let i = 0; i < 40 && !gone; i++) await delay(50); }
}
await one(0, true).catch((e) => console.log("block error", e)); // how the tools do on a main process blocked on purpose
await Promise.all(Array.from({ length: PAR }, async (_, slot) => { while (Date.now() < end && kindB < 2) await one(slot).catch((e) => console.log("loop error", e)); }));
times.sort((a, b) => a - b);
console.log(`starts ${n - 1}, no answer ${kindB}, loading page ${kindA}, ok ms median ${times[times.length >> 1]} max ${times.at(-1)}`);
process.exit(0);
