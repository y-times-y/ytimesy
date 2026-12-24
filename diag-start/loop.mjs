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
async function one(slot) {
  const id = ++n, dir = join(DIR, `run-${slot}`), port = 24100 + slot;
  rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, "home/.codex"), { recursive: true }); mkdirSync(join(dir, "profile"), { recursive: true });
  const identity = `x.${b64({ u: "user-e2e", d: "3d01a5bb-0b16-4c5e-9432-3b06998e2895" })}.y`;
  writeFileSync(join(dir, "profile/local-chats.json"), JSON.stringify({ version: 1, device: { deviceId: "3d01a5bb-0b16-4c5e-9432-3b06998e2895", identity: `p:${Buffer.from(identity).toString("base64")}`, edgeUrl: origin, expiresAt: Date.now() + 9e8 }, keys: { anthropic: `p:${Buffer.from("sk-ant-fake").toString("base64")}` }, folders: [] }));
  const log = openSync(join(dir, "app.log"), "w"), at = Date.now();
  const env = { PATH: `${DIR}/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: join(dir, "home"), SHELL: "/bin/zsh", TMPDIR: process.env.TMPDIR, USER: "e2e", LANG: "en_US.UTF-8",
    YTIMESY_DEV_HIDE_WINDOW: "1", YTIMESY_DEV_AUTO_CONFIRM: "1", YTIMESY_DEV_AUTO_RECOVERY_FILE: join(dir, "profile/recovery-key.txt"), YTIMESY_CLAUDE_BIN: `${DIR}/bin/claude`,
    YTIMESY_LOCAL_DEVICES: "*", YTIMESY_LOCAL_FIRST: "*", YTIMESY_LOCAL_ONLY: "*", YTIMESY_LOCAL_MODEL_BASE_URL: origin, YTIMESY_DEV_CODEX_BACKEND: origin };
  const child = spawn(ELECTRON, [DESK, `--app-url=${origin}`, `--user-data-dir=${dir}/profile`, `--remote-debugging-port=${port}`, "--use-mock-keychain"], { stdio: ["ignore", log, log], env });
  let gone = false; child.once("exit", () => { gone = true; });
  let ok = 0, last = "";
  while (Date.now() - at < 25_000 && !gone) {
    const list = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).catch((e) => String(e));
    last = JSON.stringify(list).slice(0, 300);
    ok = Array.isArray(list) && list.some((p) => p.url.startsWith(origin)) ? ok + 1 : 0;
    if (ok >= 3) break;
    await delay(150);
  }
  if (ok >= 3) times.push(Date.now() - at);
  else {
    stuck++;
    console.log(`#${id} STUCK gone=${gone} exit=${child.exitCode} ${last}`);
    const keep = join(DIR, `stuck-${id}`); mkdirSync(keep, { recursive: true });
    if (!gone && stuck <= 3) {
      writeFileSync(join(keep, "ps.txt"), (await sh("ps", ["-axo", "pid=,ppid=,stat=,etime=,%cpu=,ucomm=,command="])).split("\n").filter((l) => l.split(/\s+/).includes(String(child.pid))).join("\n"));
      const t = await sh("/usr/bin/sample", [String(child.pid), "2", "-mayDie"]); writeFileSync(join(keep, "sample.txt"), t);
      console.log(readFileSync(join(keep, "ps.txt"), "utf8")); console.log(t.split("Total number in stack")[0].slice(0, 40_000));
      const b = await sh("sudo", ["-n", "lldb", "-p", String(child.pid), "--batch", "-o", "thread backtrace all"]); writeFileSync(join(keep, "lldb.txt"), b); console.log(b.slice(0, 40_000));
    }
    cpSync(join(dir, "app.log"), join(keep, "app.log"));
  }
  if (id === 1) console.log(readFileSync(join(dir, "app.log"), "utf8").slice(0, 1500));
  if (!gone) { child.kill("SIGTERM"); for (let i = 0; i < 40 && !gone; i++) await delay(100); if (!gone) child.kill("SIGKILL"); }
}
await Promise.all(Array.from({ length: PAR }, async (_, slot) => { while (Date.now() < end && stuck < 40) await one(slot).catch((e) => console.log("loop error", e)); }));
times.sort((a, b) => a - b);
console.log(`starts ${n}, stuck ${stuck}, ok ms median ${times[times.length >> 1]} max ${times.at(-1)}`);
process.exit(0);
