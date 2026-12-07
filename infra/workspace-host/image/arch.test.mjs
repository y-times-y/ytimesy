// The guest image and host setup on both CPU architectures: x86_64 exactly as before, and aarch64 (Graviton bare metal,
// e.g. m7g.metal) beside it. Offline: shell scripts run in their dry-run modes or against stubbed commands.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFirecrackerBackendFromEnv } from "../firecracker.mjs";
import { fetchPlan, parseManifest } from "./artifacts.mjs";
import { kernelConfigUrl, missingKernelOptions } from "./check-kernel.mjs";
import { buildManifest } from "./make-manifest.mjs";
import {
	ARCHES,
	ARTIFACTS,
	ELF_MACHINE,
	FIRECRACKER,
	HOST_PATHS,
	KERNEL_REQUIRED,
	ROOTFS_REQUIRED,
	artifactsFor,
	bootArgsFor,
	detectArch,
	firecrackerFor,
	kernelRequiredFor,
	normalizeArch,
} from "./spec.mjs";
import { verifyImage } from "./verify-image.mjs";

const here = (name) => new URL(name, import.meta.url).pathname;
const hex = (c) => c.repeat(64);
const X86_BOOT_ARGS = "console=ttyS0 quiet loglevel=3 reboot=k panic=1 pci=off";

test("the architectures are x86_64 and aarch64, whatever the platform calls them", () => {
	assert.deepEqual([...ARCHES], ["x86_64", "aarch64"]);
	for (const name of ["x86_64", "amd64", "x64", "X86_64"]) assert.equal(normalizeArch(name), "x86_64");
	for (const name of ["aarch64", "arm64", "ARM64"]) assert.equal(normalizeArch(name), "aarch64");
	assert.throws(() => normalizeArch("riscv64"), /riscv64/);
	assert.throws(() => normalizeArch(""), /architecture/);
});

test("the host's own architecture comes from YTIMESY_FC_ARCH, else from Node", () => {
	assert.equal(detectArch({}, "x64"), "x86_64");
	assert.equal(detectArch({}, "arm64"), "aarch64");
	assert.equal(detectArch({ YTIMESY_FC_ARCH: "aarch64" }, "x64"), "aarch64");
	assert.equal(detectArch({ YTIMESY_FC_ARCH: " x86_64 " }, "arm64"), "x86_64");
	assert.throws(() => detectArch({}, "ia32"), /ia32/);
});

test("x86_64 keeps today's pins exactly; aarch64 pins the real v1.10.1 arm release and its checksum", () => {
	assert.deepEqual(firecrackerFor("x86_64"), {
		...FIRECRACKER,
		arch: "x86_64",
		tarball: "firecracker-v1.10.1-x86_64.tgz",
		releaseDir: "release-v1.10.1-x86_64",
		firecrackerFile: "firecracker-v1.10.1-x86_64",
		jailerFile: "jailer-v1.10.1-x86_64",
	});
	const arm = firecrackerFor("aarch64");
	assert.equal(arm.version, FIRECRACKER.version);
	// From the release's own firecracker-v1.10.1-aarch64.tgz.sha256.txt (fetched 2026-12-06).
	assert.equal(arm.tarballSha256, "9e3641071de140979afaac0c52fdc107baeba398bdb5709c12f77ee469207fcd");
	assert.equal(arm.tarball, "firecracker-v1.10.1-aarch64.tgz");
	assert.equal(arm.releaseDir, "release-v1.10.1-aarch64");
	assert.equal(arm.firecrackerFile, "firecracker-v1.10.1-aarch64");
	assert.equal(arm.jailerFile, "jailer-v1.10.1-aarch64");
	assert.equal(arm.kernelBase, "https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/v1.10/aarch64");
	assert.equal(arm.kernel, "vmlinux-6.1.102");
	assert.notEqual(arm.tarballSha256, FIRECRACKER.tarballSha256);
});

test("each architecture has its own place in the release bucket; x86_64's is unchanged", () => {
	assert.deepEqual(artifactsFor("x86_64"), ARTIFACTS);
	assert.equal(ARTIFACTS.prefix, "workspace-host-fc/");
	assert.equal(ARTIFACTS.manifestKey, "workspace-host-fc/latest.json");
	const arm = artifactsFor("aarch64");
	assert.equal(arm.bucket, ARTIFACTS.bucket);
	assert.equal(arm.region, ARTIFACTS.region);
	// Under the same bucket prefix a host's read grant already covers, but a separate manifest and version folder.
	assert.equal(arm.prefix, "workspace-host-fc/aarch64/");
	assert.equal(arm.manifestKey, "workspace-host-fc/latest-aarch64.json");
	assert.ok(arm.prefix.startsWith(ARTIFACTS.prefix));
});

test("the x86_64 manifest is byte-identical to what it was before aarch64 existed", () => {
	const manifest = buildManifest({ kernelSha256: hex("a"), imageSha256: hex("b"), imageBytes: 123 });
	assert.equal(
		JSON.stringify(manifest),
		'{"version":"6173cf9d3267","kernel":{"key":"workspace-host-fc/6173cf9d3267/vmlinux","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"image":{"key":"workspace-host-fc/6173cf9d3267/base.ext4.zst","sha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","bytes":123,"compression":"zstd"}}',
	);
	assert.deepEqual(buildManifest({ kernelSha256: hex("a"), imageSha256: hex("b"), imageBytes: 123, arch: "x86_64" }), manifest);
});

test("the aarch64 manifest names its architecture and keeps its files in the arm folder", () => {
	const manifest = buildManifest({ kernelSha256: hex("a"), imageSha256: hex("b"), imageBytes: 123, arch: "aarch64" });
	assert.equal(manifest.arch, "aarch64");
	assert.match(manifest.version, /^[0-9a-f]{12}$/);
	assert.equal(manifest.kernel.key, `workspace-host-fc/aarch64/${manifest.version}/vmlinux`);
	assert.equal(manifest.image.key, `workspace-host-fc/aarch64/${manifest.version}/base.ext4.zst`);
	assert.notEqual(manifest.version, buildManifest({ kernelSha256: hex("a"), imageSha256: hex("b"), imageBytes: 123 }).version, "the same bytes on another architecture are another version");
	assert.equal(parseManifest(JSON.stringify(manifest), "aarch64").version, manifest.version);
});

test("a host never takes the other architecture's artifacts", () => {
	const x86 = buildManifest({ kernelSha256: hex("a"), imageSha256: hex("b"), imageBytes: 1 });
	const arm = buildManifest({ kernelSha256: hex("c"), imageSha256: hex("d"), imageBytes: 1, arch: "aarch64" });
	assert.equal(parseManifest(JSON.stringify(x86)).version, x86.version, "x86_64 is the default");
	assert.equal(parseManifest(JSON.stringify(x86), "x86_64").version, x86.version);
	assert.throws(() => parseManifest(JSON.stringify(arm), "x86_64"), /x86_64|aarch64/);
	assert.throws(() => parseManifest(JSON.stringify(x86), "aarch64"), /aarch64/);
	assert.throws(() => parseManifest(JSON.stringify({ ...arm, arch: "x86_64" }), "aarch64"), /architecture/);
	// An arm manifest that points an x86 host's folder is refused too.
	const crossed = { ...x86, kernel: { ...x86.kernel, key: `workspace-host-fc/aarch64/${x86.version}/vmlinux` } };
	assert.throws(() => parseManifest(JSON.stringify(crossed), "x86_64"), /kernel entry/);
	// Fetch targets are the same host paths on both.
	assert.deepEqual(fetchPlan(arm, null).map((step) => step.target), [HOST_PATHS.kernel, HOST_PATHS.baseImage]);
});

test("the arm kernel is checked for what Firecracker on arm64 needs, on top of everything x86 needs", () => {
	assert.deepEqual(kernelRequiredFor("x86_64"), KERNEL_REQUIRED);
	const arm = kernelRequiredFor("aarch64");
	for (const name of Object.keys(KERNEL_REQUIRED)) assert.ok(name in arm, name);
	for (const name of ["CONFIG_ARM64", "CONFIG_VIRTIO_MMIO", "CONFIG_RTC_DRV_PL031", "CONFIG_ARM_GIC_V3", "CONFIG_ARM_ARCH_TIMER", "CONFIG_SERIAL_OF_PLATFORM"]) {
		assert.ok(name in arm, `${name} is required on aarch64`);
		assert.ok(!(name in KERNEL_REQUIRED), `${name} is not an x86 requirement`);
		assert.ok(arm[name].length > 10, `${name} says why`);
	}
});

test("the published arm kernel has every option the guest needs", () => {
	const fixture = readFileSync(here("./kernel-6.1.102.aarch64.required.fixture"), "utf8");
	assert.deepEqual(missingKernelOptions(fixture, kernelRequiredFor("aarch64")), []);
	const broken = fixture.replace("CONFIG_VIRTIO_MMIO=y", "# CONFIG_VIRTIO_MMIO is not set").replace("CONFIG_ARM64=y\n", "");
	assert.deepEqual(missingKernelOptions(broken, kernelRequiredFor("aarch64")).sort(), ["CONFIG_ARM64", "CONFIG_VIRTIO_MMIO"]);
	assert.equal(kernelConfigUrl("vmlinux-6.1.102", "aarch64"), "https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/v1.10/aarch64/vmlinux-6.1.102.config");
	assert.equal(kernelConfigUrl(), "https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/v1.10/x86_64/vmlinux-6.1.102.config");
});

test("kernel boot arguments: x86_64 unchanged, aarch64 keeps the boot console as Firecracker's arm guide says", () => {
	assert.equal(bootArgsFor("x86_64"), X86_BOOT_ARGS);
	assert.equal(bootArgsFor("aarch64"), `keep_bootcon ${X86_BOOT_ARGS}`);
});

test("the agent takes its boot arguments from the host's architecture", () => {
	const arm = createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_ARCH: "aarch64" });
	const x86 = createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_ARCH: "x86_64" });
	assert.equal(arm.bootArgs, bootArgsFor("aarch64"));
	assert.equal(x86.bootArgs, X86_BOOT_ARGS);
	assert.equal(arm.arch, "aarch64");
	assert.equal(x86.arch, "x86_64");
	assert.equal(createFirecrackerBackendFromEnv({ YTIMESY_FC_ARCH: "arm64" }).arch, "aarch64");
	assert.throws(() => createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_ARCH: "mips" }), /mips/);
});

test("the disk checks tell the two architectures' programs apart by their ELF header", () => {
	assert.equal(ELF_MACHINE.x86_64, 0x3e);
	assert.equal(ELF_MACHINE.aarch64, 0xb7);
	const elf = (machine) => {
		const header = Buffer.alloc(64);
		header.write("\x7fELF", 0, "latin1");
		header.writeUInt16LE(machine, 18);
		return header;
	};
	const run = (image, request) => {
		if (request.startsWith("stat ")) return ROOTFS_REQUIRED.directories.includes(request.slice(5)) ? "Type: directory" : "Type: regular";
		if (request === "cat /etc/passwd") return "agent:x:1000:1000::/home/agent:/bin/bash\n";
		return "";
	};
	assert.deepEqual(verifyImage("img", run), [], "no architecture asked, no ELF check (as before)");
	assert.deepEqual(verifyImage("img", run, { arch: "aarch64", readBinary: () => elf(0xb7) }), []);
	assert.deepEqual(verifyImage("img", run, { arch: "x86_64", readBinary: () => elf(0x3e) }), []);
	const wrong = verifyImage("img", run, { arch: "aarch64", readBinary: () => elf(0x3e) });
	assert.equal(wrong.length, 1);
	assert.match(wrong[0], /x86_64|aarch64/);
	assert.match(verifyImage("img", run, { arch: "aarch64", readBinary: () => Buffer.from("not an elf file at all, sorry!") })[0], /ELF/);
});

// ---- the shell scripts -------------------------------------------------------------------------------------------

const script = (name, args, env, input) => spawnSync("bash", [here(`./${name}`), ...args], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8", input });

test("print-env gives the arm release URL and checksum for aarch64 and today's lines, in order, for x86_64", () => {
	const x86 = execFileSync("node", [here("./print-env.mjs")], { env: { PATH: process.env.PATH, YTIMESY_FC_ARCH: "x86_64" }, encoding: "utf8" });
	const before = readFileSync(here("./arch-snapshots/print-env.x86_64.before"), "utf8");
	assert.equal(x86.split("\n").slice(0, before.trim().split("\n").length).join("\n"), before.trim(), "every earlier line is unchanged and in place");
	assert.match(x86, /^FC_ARCH='x86_64'$/m);
	const arm = execFileSync("node", [here("./print-env.mjs")], { env: { PATH: process.env.PATH, YTIMESY_FC_ARCH: "aarch64" }, encoding: "utf8" });
	assert.match(arm, /^FC_URL='https:\/\/github\.com\/firecracker-microvm\/firecracker\/releases\/download\/v1\.10\.1\/firecracker-v1\.10\.1-aarch64\.tgz'$/m);
	assert.match(arm, /^FC_SHA256='9e3641071de140979afaac0c52fdc107baeba398bdb5709c12f77ee469207fcd'$/m);
	assert.match(arm, /^FC_ARCH='aarch64'$/m);
	assert.equal(execFileSync("node", [here("./print-env.mjs"), "aarch64"], { env: { PATH: process.env.PATH }, encoding: "utf8" }), arm, "an argument works as the variable does");
});

test("host setup on an arm host installs the arm release, checks its checksum and fetches the arm artifacts", () => {
	const result = script("host-setup.sh", [], { WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", YTIMESY_FC_ARCH: "aarch64" });
	assert.equal(result.status, 0, result.stderr);
	const lines = result.stdout.split("\n").filter((line) => line.startsWith("+ "));
	const joined = lines.join("\n");
	assert.match(joined, /firecracker-v1\.10\.1-aarch64\.tgz/);
	assert.match(joined, /9e3641071de140979afaac0c52fdc107baeba398bdb5709c12f77ee469207fcd/);
	assert.doesNotMatch(joined, /x86_64/);
	assert.ok(lines.some((line) => /fetch-artifacts\.mjs/.test(line) && /YTIMESY_FC_ARCH=aarch64/.test(line)), `the artifact fetch is told the architecture:\n${joined}`);
	const x86 = script("host-setup.sh", [], { WORKSPACE_HOST_RUNTIME: "firecracker", HOST_SETUP_DRY_RUN: "1", YTIMESY_FC_ARCH: "x86_64" });
	assert.match(x86.stdout, /firecracker-v1\.10\.1-x86_64\.tgz/);
	assert.doesNotMatch(x86.stdout, /aarch64/);
});

test("without /dev/kvm an arm host is told it needs a bare-metal instance, an x86 host is told the same, with an x86 example", () => {
	if (process.platform === "linux") return;
	const bin = mkdtempSync(join(tmpdir(), "setup-bin-"));
	const arm = spawnSync("bash", [here("./host-setup.sh")], { env: { PATH: `${bin}:${process.env.PATH}`, WORKSPACE_HOST_RUNTIME: "firecracker", YTIMESY_FC_ARCH: "aarch64" }, encoding: "utf8" });
	assert.equal(arm.status, 1);
	assert.match(arm.stdout + arm.stderr, /\.metal/);
	const x86 = spawnSync("bash", [here("./host-setup.sh")], { env: { PATH: `${bin}:${process.env.PATH}`, WORKSPACE_HOST_RUNTIME: "firecracker", YTIMESY_FC_ARCH: "x86_64" }, encoding: "utf8" });
	assert.match(x86.stdout + x86.stderr, /bare-metal instance \(for example m7i\.metal-24xl\)/);
});

test("publish-image puts arm builds in the arm folder with their own manifest, x86 builds where they always went", () => {
	const dir = mkdtempSync(join(tmpdir(), "publish-"));
	for (const [arch, manifest] of [
		["x86_64", buildManifest({ kernelSha256: hex("a"), imageSha256: hex("b"), imageBytes: 1 })],
		["aarch64", buildManifest({ kernelSha256: hex("c"), imageSha256: hex("d"), imageBytes: 1, arch: "aarch64" })],
	]) {
		writeFileSync(join(dir, "latest.json"), JSON.stringify(manifest));
		const result = script("publish-image.sh", [dir], { DRY_RUN: "1" });
		assert.equal(result.status, 0, result.stderr);
		const lines = result.stdout.split("\n").filter((line) => line.startsWith("+ aws s3 cp"));
		const prefix = arch === "x86_64" ? "workspace-host-fc/" : "workspace-host-fc/aarch64/";
		const latest = arch === "x86_64" ? "workspace-host-fc/latest.json" : "workspace-host-fc/latest-aarch64.json";
		assert.deepEqual(lines.map((line) => line.split(" ").at(-1)), [`s3://ytimesy-origin-releases/${prefix}${manifest.version}/vmlinux`, `s3://ytimesy-origin-releases/${prefix}${manifest.version}/base.ext4.zst`, `s3://ytimesy-origin-releases/${latest}`], arch);
		assert.match(result.stdout, new RegExp(`published ${manifest.version}`));
	}
});

test("the image build refuses a machine of the other architecture, with what to do", () => {
	const bin = mkdtempSync(join(tmpdir(), "build-bin-"));
	for (const [name, body] of [
		["id", "echo 0"],
		["uname", 'if [ "$1" = -m ]; then echo "$FAKE_UNAME"; else /usr/bin/uname "$@"; fi'],
	]) {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	}
	const run = (env) => spawnSync("bash", [here("./build-rootfs.sh"), join(bin, "out")], { env: { PATH: `${bin}:${process.env.PATH}`, ...env }, encoding: "utf8" });
	const wrong = run({ FAKE_UNAME: "aarch64", FC_ARCH: "x86_64" });
	assert.equal(wrong.status, 1);
	assert.match(wrong.stderr, /build on aarch64|natively|x86_64/);
	const unknown = run({ FAKE_UNAME: "riscv64" });
	assert.equal(unknown.status, 1);
	assert.match(unknown.stderr, /riscv64/);
});

test("the arm build box script has what the x86 one has: Docker, Node 22 for arm, the sources by link, the build, the uploads by link", () => {
	execFileSync("bash", ["-n", here("./arm-build-userdata.sh")]);
	const result = script("arm-build-userdata.sh", [], { ARM_BUILD_DRY_RUN: "1", SRC_URL: "https://example.test/src.tgz", OUT_PUT_BASE: "https://example.test/put", KERNEL_PUT_URL: "https://example.test/put/kernel", IMAGE_PUT_URL: "https://example.test/put/image", MANIFEST_PUT_URL: "https://example.test/put/manifest" });
	assert.equal(result.status, 0, result.stderr);
	const lines = result.stdout.split("\n").filter((line) => line.startsWith("+ "));
	const joined = lines.join("\n");
	assert.match(joined, /docker\.io/);
	assert.match(joined, /node-v22\.[0-9.]+-linux-arm64\.tar\.xz/);
	assert.doesNotMatch(joined, /linux-x64/);
	assert.match(joined, /https:\/\/example\.test\/src\.tgz/);
	assert.match(joined, /FC_ARCH=aarch64/);
	assert.match(joined, /build-rootfs\.sh/);
	for (const url of ["https://example.test/put/kernel", "https://example.test/put/image", "https://example.test/put/manifest"]) assert.match(joined, new RegExp(`curl .*-T .* ${url.replaceAll(".", "\\.")}`));
	assert.ok(lines.findIndex((line) => line.includes("build-rootfs.sh")) < lines.findIndex((line) => line.includes("/put/manifest")), "the manifest goes up last");
	assert.match(result.stdout, /shutdown/);
});

test("the soak bootstrap installs the arm release on an arm host and the x86 one, as before, on an x86 host", () => {
	execFileSync("bash", ["-n", here("./soak-userdata.sh")]);
	const env = { SOAK_DRY_RUN: "1", SRC_URL: "https://example.test/src.tgz", KERNEL_URL: "https://example.test/k", IMAGE_URL: "https://example.test/i", RESULT_PUT_URL: "https://example.test/r" };
	const arm = script("soak-userdata.sh", [], { ...env, YTIMESY_FC_ARCH: "aarch64" });
	assert.equal(arm.status, 0, arm.stderr);
	assert.match(arm.stdout, /release-v1\.10\.1-aarch64\/firecracker-v1\.10\.1-aarch64/);
	assert.match(arm.stdout, /node-v22\.[0-9.]+-linux-arm64\.tar\.xz/);
	assert.doesNotMatch(arm.stdout, /x86_64|linux-x64/);
	const x86 = script("soak-userdata.sh", [], { ...env, YTIMESY_FC_ARCH: "x86_64" });
	assert.match(x86.stdout, /release-v1\.10\.1-x86_64\/firecracker-v1\.10\.1-x86_64/);
	assert.match(x86.stdout, /node-v22\.[0-9.]+-linux-x64\.tar\.xz/);
	assert.doesNotMatch(x86.stdout, /aarch64|linux-arm64/);
});
