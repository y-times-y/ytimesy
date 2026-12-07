import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FIRECRACKER, GUEST_NETWORK, HOST_PATHS } from "./spec.mjs";

const here = (name) => new URL(name, import.meta.url).pathname;
// The architecture is pinned so these x86_64 expectations hold on any developer machine (an arm Mac included).
const setup = (env) => spawnSync("bash", [here("./host-setup.sh")], { env: { PATH: process.env.PATH, YTIMESY_FC_ARCH: "x86_64", ...env }, encoding: "utf8" });

test("the shell scripts parse", () => {
	for (const script of ["host-setup.sh", "build-rootfs.sh", "publish-image.sh"]) execFileSync("bash", ["-n", here(`./${script}`)]);
});

test("a Docker host (the default) does nothing at all", () => {
	for (const env of [{}, { WORKSPACE_HOST_RUNTIME: "docker" }]) {
		const result = setup(env);
		assert.equal(result.status, 0);
		assert.equal(result.stdout + result.stderr, "");
	}
});

test("a Firecracker host, in order: kvm modules and forwarding, pinned binaries, XFS reflink volume, artifacts, guest firewall", () => {
	const result = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1" });
	assert.equal(result.status, 0, result.stderr);
	const lines = result.stdout.split("\n").filter((line) => line.startsWith("+ "));
	const at = (needle) => {
		const index = lines.findIndex((line) => line.includes(needle));
		assert.ok(index >= 0, `no step: ${needle}\n${lines.join("\n")}`);
		return index;
	};
	const order = [
		at("modprobe tun"),
		at("net.ipv4.ip_forward=1"),
		at(`releases/download/${FIRECRACKER.version}/firecracker-${FIRECRACKER.version}-x86_64.tgz`),
		at(FIRECRACKER.tarballSha256),
		at("mkfs.xfs -f -m reflink=1 -L ytimesy-fc"),
		at(`mount ${HOST_PATHS.root}`),
		at("fetch-artifacts.mjs"),
		at(`-t nat -A POSTROUTING -s ${GUEST_NETWORK.cidr} ! -d ${GUEST_NETWORK.cidr} -j MASQUERADE`),
		at(`FORWARD 1 -s ${GUEST_NETWORK.cidr} -d ${GUEST_NETWORK.metadata} -j DROP`),
		at(`FORWARD 2 -s ${GUEST_NETWORK.cidr} -d ${GUEST_NETWORK.cidr} -j DROP`),
		at(`INPUT 1 -s ${GUEST_NETWORK.cidr} -j DROP`),
	];
	assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("without /dev/kvm a real (not dry) run stops with the reason, before changing anything", () => {
	if (process.platform === "linux") return;
	const bin = mkdtempSync(join(tmpdir(), "setup-bin-"));
	const result = spawnSync("bash", [here("./host-setup.sh")], { env: { PATH: `${bin}:${process.env.PATH}`, WORKSPACE_HOST_RUNTIME: "firecracker", YTIMESY_FC_ARCH: "x86_64" }, encoding: "utf8" });
	assert.equal(result.status, 1);
	assert.match(result.stdout + result.stderr, /bare-metal/);
	assert.doesNotMatch(result.stdout + result.stderr, /NestedVirtualization/, "nested virtualization lost VMs under load; the message must not send anyone back to it");
	writeFileSync(join(bin, "unused"), "");
});

test("firecracker v1.10.1 is pinned with the checksum its release publishes", () => {
	assert.equal(FIRECRACKER.version, "v1.10.1");
	assert.match(FIRECRACKER.tarballSha256, /^[0-9a-f]{64}$/);
});

test("huge pages: reserved from the host's RAM (8 GiB left over) only when WORKSPACE_HOST_FC_HUGEPAGES=2M", () => {
	const plain = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1" });
	assert.ok(!plain.stdout.includes("nr_hugepages"), "no huge pages by default");
	const result = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", WORKSPACE_HOST_FC_HUGEPAGES: "2M", HOST_SETUP_MEM_MIB: "65536" });
	assert.equal(result.status, 0, result.stderr);
	const lines = result.stdout.split("\n").filter((line) => line.startsWith("+ "));
	// (65536 - 8192) MiB / 2 MiB per page
	const index = lines.findIndex((line) => line.includes("vm.nr_hugepages=28672"));
	assert.ok(index >= 0, lines.join("\n"));
	assert.ok(lines.some((line) => line.includes("hugetlbfs")), "hugetlbfs is mounted if it is not");
	assert.ok(index < lines.findIndex((line) => line.includes("fetch-artifacts.mjs")), "reserved before the machines start");
});

test("huge pages: the reserve left for the host can be changed, and a host smaller than the reserve gets no pool", () => {
	const wider = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", WORKSPACE_HOST_FC_HUGEPAGES: "2M", HOST_SETUP_MEM_MIB: "65536", WORKSPACE_HOST_FC_HUGEPAGES_RESERVE_MIB: "16384" });
	assert.ok(wider.stdout.includes("vm.nr_hugepages=24576"));
	const tiny = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", WORKSPACE_HOST_FC_HUGEPAGES: "2M", HOST_SETUP_MEM_MIB: "4096" });
	assert.ok(!tiny.stdout.includes("vm.nr_hugepages"), tiny.stdout);
});

test("an unknown huge page size is refused", () => {
	const result = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", WORKSPACE_HOST_FC_HUGEPAGES: "1G" });
	assert.equal(result.status, 1);
	assert.match(result.stdout + result.stderr, /WORKSPACE_HOST_FC_HUGEPAGES/);
});

test("transparent huge pages are turned on (always, defer+madvise) now and at every boot, only on a Firecracker host", () => {
	const result = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1" });
	assert.equal(result.status, 0, result.stderr);
	const lines = result.stdout.split("\n").filter((line) => line.startsWith("+ "));
	assert.ok(lines.some((line) => line.includes("transparent_hugepage/enabled") && line.includes("always")), lines.join("\n"));
	assert.ok(lines.some((line) => line.includes("transparent_hugepage/defrag") && line.includes("defer+madvise")), lines.join("\n"));
	assert.ok(lines.some((line) => line.includes("/etc/tmpfiles.d/ytimesy-thp.conf")), lines.join("\n"));
	assert.equal(setup({ WORKSPACE_HOST_RUNTIME: "docker" }).stdout, "");
});

test("the agent's Firecracker settings are written to an env file the service reads, with the guest DNS from the VPC (base + 2), else 1.1.1.1", () => {
	const result = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", HOST_SETUP_VPC_CIDR: "10.20.0.0/16" });
	assert.equal(result.status, 0, result.stderr);
	const text = result.stdout;
	assert.match(text, /\/etc\/workspace-host\/firecracker\.env/);
	assert.match(text, /WORKSPACE_HOST_FC_DNS=10\.20\.0\.2/);
	assert.match(text, new RegExp(`WORKSPACE_HOST_FC_DIR=${HOST_PATHS.root}`));
	assert.match(text, new RegExp(`WORKSPACE_HOST_FC_BIN=${HOST_PATHS.firecracker}`));
	assert.match(text, new RegExp(`WORKSPACE_HOST_FC_KERNEL=${HOST_PATHS.kernel}`));
	const fallback = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", HOST_SETUP_VPC_CIDR: "" });
	assert.match(fallback.stdout, /WORKSPACE_HOST_FC_DNS=1\.1\.1\.1/);
	const junk = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", HOST_SETUP_VPC_CIDR: "not-a-cidr" });
	assert.match(junk.stdout, /WORKSPACE_HOST_FC_DNS=1\.1\.1\.1/);
});

test("the env file keeps the huge page and io settings an operator exported, and never turns explicit huge pages on by itself", () => {
	const off = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", HOST_SETUP_VPC_CIDR: "10.0.0.0/16" });
	assert.doesNotMatch(off.stdout, /WORKSPACE_HOST_FC_HUGEPAGES=2M/);
	const on = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", HOST_SETUP_VPC_CIDR: "10.0.0.0/16", WORKSPACE_HOST_FC_HUGEPAGES: "2M", WORKSPACE_HOST_FC_IO_ENGINE: "Async" });
	assert.match(on.stdout, /WORKSPACE_HOST_FC_HUGEPAGES=2M/);
	assert.match(on.stdout, /WORKSPACE_HOST_FC_IO_ENGINE=Async/);
});

test("the VMs live in their own slice, capped below the host's RAM minus a reserve (the larger of 4 GiB and 8 percent), so a memory spike kills a VM, never the agent", () => {
	const slice = (mem) => {
		const result = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", HOST_SETUP_VPC_CIDR: "10.0.0.0/16", HOST_SETUP_MEM_MIB: mem });
		assert.equal(result.status, 0, result.stderr);
		return result.stdout;
	};
	const big = slice("65536"); // 8 percent is 5242 MiB, more than 4 GiB
	assert.match(big, /write \/etc\/systemd\/system\/ytimesy-vms\.slice:/);
	assert.match(big, /^\+\s+MemoryMax=60294M$/m);
	assert.match(big, /^\+\s+MemoryHigh=57279M$/m, "throttles at 95 percent of the cap before the kernel kills anything");
	assert.match(big, /^\+\s+MemorySwapMax=0$/m);
	const mid = slice("32768"); // 8 percent is 2621 MiB, so the 4 GiB floor applies
	assert.match(mid, /^\+\s+MemoryMax=28672M$/m);
	assert.match(mid, /^\+\s+MemoryHigh=27238M$/m);
	const tiny = slice("4096"); // nothing is left after the reserve: no cap, never a zero or negative one
	assert.doesNotMatch(tiny, /MemoryMax=|MemoryHigh=/);
	assert.match(tiny, /MemorySwapMax=0/);
});

test("the slice is loaded and started before any VM, and the agent is told to use scopes", () => {
	const result = setup({ WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", HOST_SETUP_VPC_CIDR: "10.0.0.0/16", HOST_SETUP_MEM_MIB: "65536" });
	const lines = result.stdout.split("\n").filter((line) => line.startsWith("+ "));
	const at = (needle) => {
		const index = lines.findIndex((line) => line.includes(needle));
		assert.ok(index >= 0, `no step: ${needle}`);
		return index;
	};
	assert.ok(at("write /etc/systemd/system/ytimesy-vms.slice") < at("systemctl daemon-reload"));
	assert.ok(at("systemctl daemon-reload") < at("systemctl start ytimesy-vms.slice"));
	assert.match(result.stdout, /WORKSPACE_HOST_FC_SCOPE=on/);
	assert.ok(at("systemctl start ytimesy-vms.slice") < at("fetch-artifacts.mjs"), "set up before the host can take a workspace");
});

test("a Docker host gets no slice", () => {
	const result = setup({ WORKSPACE_HOST_RUNTIME: "docker", HOST_SETUP_DRY_RUN: "1" });
	assert.doesNotMatch(result.stdout + result.stderr, /ytimesy-vms/);
});
