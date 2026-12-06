import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertKernelConfig, kernelConfigUrl, missingKernelOptions, parseKernelConfig } from "./check-kernel.mjs";
import { FIRECRACKER, KERNEL_REQUIRED } from "./spec.mjs";

const real = readFileSync(new URL("./kernel-6.1.102.required.fixture", import.meta.url), "utf8");

test("the chosen kernel's published options include everything the guest needs", () => {
	assert.equal(FIRECRACKER.kernel, "vmlinux-6.1.102");
	assert.deepEqual(missingKernelOptions(real), []);
	assertKernelConfig(real);
});

test("a missing, unset or module-only option is reported with why it is needed", () => {
	const broken = `${real}\n# CONFIG_VIRTIO_VSOCKETS is not set\n`.replace("CONFIG_VIRTIO_VSOCKETS=y", "CONFIG_VIRTIO_VSOCKETS=m").replace("CONFIG_INOTIFY_USER=y\n", "");
	assert.deepEqual(missingKernelOptions(broken).sort(), ["CONFIG_INOTIFY_USER", "CONFIG_VIRTIO_VSOCKETS"]);
	assert.throws(() => assertKernelConfig(broken), /CONFIG_VIRTIO_VSOCKETS \(host to guest channel \(guestd\)\)/);
});

test("parses values and ignores comments", () => {
	const options = parseKernelConfig("# CONFIG_A is not set\nCONFIG_B=y\nCONFIG_C=\"x y\"\n");
	assert.deepEqual([...options], [["CONFIG_B", "y"], ["CONFIG_C", '"x y"']]);
});

test("the config sits beside the kernel in the CI bucket", () => {
	assert.equal(kernelConfigUrl(), "https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/v1.10/x86_64/vmlinux-6.1.102.config");
	assert.ok(Object.keys(KERNEL_REQUIRED).every((name) => /^CONFIG_[A-Z0-9_]+$/.test(name)));
});
