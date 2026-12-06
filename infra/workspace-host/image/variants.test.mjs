import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";

const script = new URL("./variants.sh", import.meta.url).pathname;
const dry = (env = {}) => spawnSync("bash", [script], { env: { PATH: process.env.PATH, VARIANTS_DRY_RUN: "1", ...env }, encoding: "utf8" });

test("the script parses", () => {
	execFileSync("bash", ["-n", script]);
});

test("a dry run lists the six variants in order, each with its environment", () => {
	const result = dry();
	assert.equal(result.status, 0, result.stderr);
	const plan = result.stdout.split("\n").filter((line) => line.startsWith("variant "));
	assert.deepEqual(
		plan.map((line) => line.split(" ")[1]),
		["native", "docker-runsc", "firecracker-default", "firecracker-async", "firecracker-hugepages", "firecracker-hugepages-async"],
	);
	const text = (name) => plan.find((line) => line.startsWith(`variant ${name} `));
	assert.match(text("docker-runsc"), /--runtime docker --expect-runtime runsc/);
	assert.doesNotMatch(text("firecracker-default"), /WORKSPACE_HOST_FC_(HUGEPAGES|IO_ENGINE)/);
	assert.match(text("firecracker-async"), /WORKSPACE_HOST_FC_IO_ENGINE=Async/);
	assert.doesNotMatch(text("firecracker-async"), /HUGEPAGES/);
	assert.match(text("firecracker-hugepages"), /WORKSPACE_HOST_FC_HUGEPAGES=2M/);
	assert.doesNotMatch(text("firecracker-hugepages"), /IO_ENGINE/);
	assert.match(text("firecracker-hugepages-async"), /WORKSPACE_HOST_FC_HUGEPAGES=2M.*WORKSPACE_HOST_FC_IO_ENGINE=Async|WORKSPACE_HOST_FC_IO_ENGINE=Async.*WORKSPACE_HOST_FC_HUGEPAGES=2M/);
	for (const line of plan.filter((entry) => !entry.startsWith("variant native "))) assert.match(line, /--phases 8 --bench-size ultra --bench-repeat 2/);
});

test("the repeat, the size and the variant list can be changed", () => {
	const result = dry({ VARIANTS_REPEAT: "3", VARIANTS_SIZE: "large", VARIANTS_ONLY: "firecracker-default,firecracker-hugepages" });
	const plan = result.stdout.split("\n").filter((line) => line.startsWith("variant "));
	assert.deepEqual(
		plan.map((line) => line.split(" ")[1]),
		["firecracker-default", "firecracker-hugepages"],
	);
	for (const line of plan) assert.match(line, /--bench-size large --bench-repeat 3/);
});

test("huge page variants reserve the pool before they run and give it back after", () => {
	const result = dry({ VARIANTS_ONLY: "firecracker-hugepages", HOST_SETUP_MEM_MIB: "65536" });
	const lines = result.stdout.split("\n");
	const reserve = lines.findIndex((line) => line.includes("vm.nr_hugepages=28672"));
	const run = lines.findIndex((line) => line.startsWith("variant firecracker-hugepages "));
	const release = lines.findIndex((line) => line.includes("vm.nr_hugepages=0"));
	assert.ok(reserve >= 0 && reserve < run && run < release, lines.join("\n"));
});

test("an unknown variant name is refused", () => {
	const result = dry({ VARIANTS_ONLY: "lxc" });
	assert.equal(result.status, 1);
	assert.match(result.stdout + result.stderr, /unknown variant/);
});

test("the summary line reads the phase 8 result (first and best totals, steady ratio, warm per-step ratios)", () => {
	const phase8 = { phase: 8, ok: true, data: { size: "ultra", vm: { total: 40, steps: { tsc: 20 } }, runs: { vm: [40, 33], native: [30, 27] }, bestVm: 33, bestNative: 27, firstRatio: 1.33, totalRatio: 1.22, warmStepRatios: { tsc: 1.5 } } };
	const out = execFileSync("bash", ["-c", `eval "$(sed -n '/^summarize() {/,/^}/p' "${script}")"; printf '%s\\n%s\\n' 'noise' '${JSON.stringify(phase8)}' | summarize firecracker-async`], { encoding: "utf8" });
	assert.deepEqual(JSON.parse(out), { variant: "firecracker-async", ok: true, size: "ultra", first_vm_s: 40, first_native_s: 30, best_vm_s: 33, best_native_s: 27, steady_ratio: 1.22, first_ratio: 1.33, warm_step_ratios: { tsc: 1.5 }, vm_steps_s: { tsc: 20 } });
});
