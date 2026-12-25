// Many starts, strictly one at a time; one that has not ended in 10 s is sampled and kept.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
const [bin, minutes, label, asNode] = [process.argv[2], Number(process.argv[3]), process.argv[4], process.argv[5]];
const end = Date.now() + minutes * 60_000; const times = []; let stuck = 0, n = 0, bad = 0;
while (Date.now() < end && stuck < 3) {
	n++;
	const lag = [0, 0, 1, 3, 10, 25, 40][n % 7];
	await new Promise((ok) => {
		const c = spawn(bin, ["child.cjs"], { env: { ...process.env, LAG: String(lag), ...(asNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}) } });
		let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
		const t = setTimeout(() => {
			stuck++; const r = spawnSync("sample", [String(c.pid), "2", "-mayDie"], { encoding: "utf8" });
			fs.writeFileSync(`stuck-${label}-${n}.txt`, r.stdout + r.stderr); console.log("STUCK", label, n, "lag", lag); c.kill("SIGKILL");
		}, 10_000);
		c.on("close", () => { clearTimeout(t); const v = Number(out.trim()); if (v >= 0 && out.trim()) times.push(v); else { bad++; if (bad < 3) console.log("BAD", out.slice(0, 300)); } ok(); });
	});
}
times.sort((a, b) => a - b); const q = (p) => times[Math.floor((times.length - 1) * p)];
console.log(label, "starts", n, "stuck", stuck, "bad", bad, "watch ms p50", q(0.5), "p99", q(0.99), "max", q(1));
