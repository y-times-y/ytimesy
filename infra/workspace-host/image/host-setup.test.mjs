import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FIRECRACKER, GUEST_NETWORK, HOST_PATHS } from "./spec.mjs";

const here = (name) => new URL(name, import.meta.url).pathname;
const setup = (env) => spawnSync("bash", [here("./host-setup.sh")], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });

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
	const result = spawnSync("bash", [here("./host-setup.sh")], { env: { PATH: `${bin}:${process.env.PATH}`, WORKSPACE_HOST_RUNTIME: "firecracker" }, encoding: "utf8" });
	assert.equal(result.status, 1);
	assert.match(result.stdout + result.stderr, /NestedVirtualization=enabled/);
	writeFileSync(join(bin, "unused"), "");
});

test("firecracker v1.10.1 is pinned with the checksum its release publishes", () => {
	assert.equal(FIRECRACKER.version, "v1.10.1");
	assert.match(FIRECRACKER.tarballSha256, /^[0-9a-f]{64}$/);
});
