// The soak bootstrap (soak-userdata.sh), proven by its dry run: the steps, their order, the values it must share with
// host-setup.sh (the VM slice sizing, the pinned Firecracker), and that it never starts without its four URLs.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";

const script = new URL("./soak-userdata.sh", import.meta.url).pathname;
const hostSetup = new URL("./host-setup.sh", import.meta.url).pathname;
const urls = {
	SRC_URL: "https://bucket.s3.amazonaws.com/src.tgz?X-Amz-Signature=aa",
	KERNEL_URL: "https://bucket.s3.amazonaws.com/vmlinux?X-Amz-Signature=bb",
	IMAGE_URL: "https://bucket.s3.amazonaws.com/base.ext4.zst?X-Amz-Signature=cc",
	RESULT_PUT_URL: "https://bucket.s3.amazonaws.com/soak.tgz?X-Amz-Signature=dd",
};
const dry = (env = {}, overrides = urls) => spawnSync("bash", [script], { env: { PATH: process.env.PATH, YTIMESY_FC_ARCH: "x86_64", SOAK_DRY_RUN: "1", HOST_SETUP_MEM_MIB: "65536", ...overrides, ...env }, encoding: "utf8" });
const plan = (result) => result.stdout.split("\n");
const at = (lines, pattern) => lines.findIndex((line) => pattern.test(line));

test("the script parses", () => {
	execFileSync("bash", ["-n", script]);
});

test("without its four URLs it refuses to start and names the missing one", () => {
	for (const name of Object.keys(urls)) {
		const without = { ...urls };
		delete without[name];
		const result = dry({}, without);
		assert.equal(result.status, 1, name);
		assert.match(result.stdout + result.stderr, new RegExp(`${name} is required`));
	}
});

test("a dry run lists every step in order, from the packages to the shutdown", () => {
	const result = dry();
	assert.equal(result.status, 0, result.stderr);
	const lines = plan(result);
	const order = [
		/apt-get install .*xfsprogs/,
		/nodejs\.org\/dist\/v22/,
		/curl -fsSL -o \/opt\/src\.tgz/,
		/firecracker-v1\.10\.1-x86_64\.tgz/,
		/install -m 0755 .*firecracker/,
		/mkfs\.xfs -f -m reflink=1/,
		/transparent_hugepage\/enabled/,
		/ytimesy-vms\.slice/,
		/systemctl start ytimesy-vms\.slice/,
		/curl -fsSL -o .*vmlinux/,
		/zstd -d --sparse/,
		/systemd-run .*ytimesy-soak/,
		/tar -czf .*soak-results\.tgz/,
		/curl -fsS -T .*soak-results\.tgz/,
		/shutdown -h now/,
	];
	let cursor = -1;
	for (const pattern of order) {
		const found = lines.findIndex((line, index) => index > cursor && pattern.test(line));
		assert.ok(found > cursor, `missing or out of order: ${pattern}\n${lines.join("\n")}`);
		cursor = found;
	}
});

test("the soak runs as a service that survives a VM going wrong: KillMode=process, OOMPolicy=continue, out of the OOM killer's way", () => {
	const line = plan(dry()).find((entry) => /systemd-run .*ytimesy-soak/.test(entry));
	assert.match(line, /-p KillMode=process/);
	assert.match(line, /-p OOMPolicy=continue/);
	assert.match(line, /-p OOMScoreAdjust=-900/);
	assert.match(line, /--wait/);
	assert.match(line, /WORKSPACE_HOST_FC_SCOPE=on/);
	assert.match(line, /WORKSPACE_HOST_FC_DIR=\/var\/lib\/ytimesy-fc/);
	assert.match(line, /soak\.mjs --inproc --csv \/var\/log\/soak\.csv/);
});

test("the soak's own flags come from SOAK_ARGS, 48 VMs for 30 minutes by default", () => {
	assert.match(plan(dry()).find((entry) => /soak\.mjs/.test(entry)), /soak\.mjs --inproc --csv \/var\/log\/soak\.csv --vms 48 --minutes 30\s*$/);
	assert.match(plan(dry({ SOAK_ARGS: "--vms 56 --minutes 45 --size small --seed 4" })).find((entry) => /soak\.mjs/.test(entry)), /--vms 56 --minutes 45 --size small --seed 4\s*$/);
});

test("THP is always with defrag deferred, as host-setup.sh sets it", () => {
	const lines = plan(dry());
	assert.ok(lines.some((line) => /echo always > .*transparent_hugepage\/enabled/.test(line)));
	assert.ok(lines.some((line) => /echo defer\+madvise > .*transparent_hugepage\/defrag/.test(line)));
});

test("the VM slice is sized exactly like host-setup.sh sizes it (RAM minus the larger of 4 GiB and 8 percent)", () => {
	const fromSoak = dry({ HOST_SETUP_MEM_MIB: "65536" }).stdout;
	const fromHostSetup = spawnSync("bash", [hostSetup], { env: { PATH: process.env.PATH, YTIMESY_FC_ARCH: "x86_64", HOST_SETUP_DRY_RUN: "1", WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_MEM_MIB: "65536", HOST_SETUP_VPC_CIDR: "10.0.0.0/16" }, encoding: "utf8" }).stdout;
	const pick = (text, name) => new RegExp(`${name}=(\\d+)M`).exec(text)?.[1];
	assert.equal(pick(fromSoak, "MemoryMax"), "60294");
	assert.equal(pick(fromSoak, "MemoryHigh"), "57279");
	assert.equal(pick(fromSoak, "MemoryMax"), pick(fromHostSetup, "MemoryMax"));
	assert.equal(pick(fromSoak, "MemoryHigh"), pick(fromHostSetup, "MemoryHigh"));
	assert.match(fromSoak, /MemorySwapMax=0/);
	// A small host keeps the 4 GiB floor.
	assert.equal(pick(dry({ HOST_SETUP_MEM_MIB: "16384" }).stdout, "MemoryMax"), String(16384 - 4096));
});

test("it uses the Firecracker version and checksum the host image pins, not its own", () => {
	const printed = execFileSync("node", [new URL("./print-env.mjs", import.meta.url).pathname], { encoding: "utf8", env: { PATH: process.env.PATH, YTIMESY_FC_ARCH: "x86_64" } });
	const version = /FC_VERSION='([^']+)'/.exec(printed)[1];
	const sha = /FC_SHA256='([^']+)'/.exec(printed)[1];
	const result = dry();
	assert.match(result.stdout, new RegExp(`firecracker-${version.replaceAll(".", "\\.")}-x86_64\\.tgz`));
	assert.match(result.stdout, new RegExp(sha));
});

test("results go up as one archive with the CSV, the soak's output, the kernel's OOM lines and the slice's counters", () => {
	const text = dry().stdout;
	for (const name of ["soak.csv", "soak.jsonl", "soak.err", "kernel-oom.txt", "slice.txt"]) assert.match(text, new RegExp(name.replace(".", "\\.")));
	assert.match(text, /memory\.events/);
	assert.match(text, /memory\.peak/);
});

test("the URLs never appear in the plan's log lines (only in the commands that use them)", () => {
	const result = dry();
	const say = result.stdout.split("\n").filter((line) => line.startsWith("soak-userdata:"));
	assert.ok(say.length > 5);
	for (const line of say) for (const url of Object.values(urls)) assert.ok(!line.includes(url), line);
});
