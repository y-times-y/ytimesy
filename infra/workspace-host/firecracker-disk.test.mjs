// Firecracker workspaces keep their disk as one ext4 file. An "image" (what create starts from) is a file:
// the base image, a template (a named copy of a workspace) or a fork's copy of its parent.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BASE_IMAGE_TAG } from "./workspace-common.mjs";
import { MIB, humanSize, imageFile, layoutFor, parseImage, shortId } from "./firecracker-disk.mjs";

const options = { dir: "/var/lib/ytimesy-fc", kernelPath: "/var/lib/ytimesy-fc/images/vmlinux", jailer: null };

describe("parseImage", () => {
	it("knows the base image, a template and a fork's copy", () => {
		assert.deepEqual(parseImage(BASE_IMAGE_TAG), { kind: "base" });
		assert.deepEqual(parseImage(undefined), { kind: "base" });
		assert.deepEqual(parseImage("ytimesy-template:project-abc123"), { kind: "template", name: "project-abc123" });
		assert.deepEqual(parseImage("ytimesy-workspace-fork:ws-0123456789"), { kind: "fork", id: "ws-0123456789" });
	});

	it("refuses anything else (a Firecracker host has no registry)", () => {
		assert.equal(parseImage("ubuntu:24.04"), null);
		assert.equal(parseImage("ytimesy-template:../escape"), null);
		assert.equal(parseImage("ytimesy-template:"), null);
	});
});

describe("layoutFor", () => {
	it("keeps a machine's files in its own directory, sockets in a short path", () => {
		const layout = layoutFor("ws-0123456789", options);
		assert.equal(layout.metaDir, "/var/lib/ytimesy-fc/vms/ws-0123456789");
		assert.equal(layout.meta, "/var/lib/ytimesy-fc/vms/ws-0123456789/meta.json");
		assert.equal(layout.rootfs, "/var/lib/ytimesy-fc/vms/ws-0123456789/rootfs.ext4");
		assert.equal(layout.config, "/var/lib/ytimesy-fc/vms/ws-0123456789/config.json");
		assert.equal(layout.log, "/var/lib/ytimesy-fc/vms/ws-0123456789/fc.log");
		assert.equal(layout.api, `/var/lib/ytimesy-fc/s/${shortId("ws-0123456789")}.api`);
		assert.equal(layout.vsock, `/var/lib/ytimesy-fc/s/${shortId("ws-0123456789")}.v`);
		assert.ok(layout.vsock.length < 100, "a unix socket path must fit in 108 bytes");
	});

	it("keeps socket paths short even for the longest workspace id", () => {
		const longest = `ws-${"a".repeat(61)}`;
		assert.ok(layoutFor(longest, options).vsock.length < 100);
	});

	it("tells the VMM the same paths when there is no jailer", () => {
		const layout = layoutFor("ws-0123456789", options);
		assert.equal(layout.seen.kernel, options.kernelPath);
		assert.equal(layout.seen.rootfs, layout.rootfs);
		assert.equal(layout.seen.vsock, layout.vsock);
		assert.equal(layout.seen.api, layout.api);
	});

	it("puts everything the VMM touches inside the jail, and names the jail's paths from inside", () => {
		const layout = layoutFor("ws-0123456789", { ...options, jailer: { chrootBase: "/var/lib/ytimesy-fc/j" } });
		const jail = `/var/lib/ytimesy-fc/j/firecracker/fc${shortId("ws-0123456789")}/root`;
		assert.equal(layout.rootfs, `${jail}/rootfs.ext4`);
		assert.equal(layout.vsock, `${jail}/v.sock`);
		assert.equal(layout.api, `${jail}/run/firecracker.socket`);
		assert.equal(layout.kernelInJail, `${jail}/vmlinux`);
		assert.deepEqual(layout.seen, { kernel: "/vmlinux", rootfs: "/rootfs.ext4", vsock: "/v.sock", api: "/run/firecracker.socket", config: "/config.json" });
		assert.equal(layout.jailId, `fc${shortId("ws-0123456789")}`);
		assert.equal(layout.metaDir, "/var/lib/ytimesy-fc/vms/ws-0123456789", "the record stays outside the jail");
	});
});

describe("imageFile", () => {
	it("maps each kind of image to a file under the state directory", () => {
		assert.equal(imageFile({ kind: "base" }, options), "/var/lib/ytimesy-fc/images/base.ext4");
		assert.equal(imageFile({ kind: "template", name: "project-abc123" }, options), "/var/lib/ytimesy-fc/templates/project-abc123.ext4");
		assert.equal(imageFile({ kind: "fork", id: "ws-0123456789" }, options), "/var/lib/ytimesy-fc/forks/ws-0123456789.ext4");
	});
});

describe("humanSize", () => {
	it("prints a size like `docker image ls` does", () => {
		assert.equal(humanSize(0), "0B");
		assert.equal(humanSize(512), "512B");
		assert.equal(humanSize(1536 * MIB), "1.5GB");
		assert.equal(humanSize(300 * MIB), "300MB");
	});
});
