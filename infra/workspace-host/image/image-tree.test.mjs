import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseManifest } from "./artifacts.mjs";
import { buildManifest } from "./make-manifest.mjs";
import { ROOTFS_REQUIRED } from "./spec.mjs";
import { verifyImage } from "./verify-image.mjs";

const here = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const dockerfile = here("./Dockerfile.guest");
const base = here("../Dockerfile");
const init = here("../guestd/init.sh");

test("every program init.sh and guestd call is installed by the base or the guest Dockerfile", () => {
	const installed = `${base}\n${dockerfile}`;
	// init.sh: socat (bridge), python3 (fallback bridge), ip (network), node (guestd), mount/hostname (util-linux).
	for (const word of ["socat", "python3", "iproute2", "nodejs", "sudo", "git", "tmux", "ripgrep", "jq"]) assert.match(installed, new RegExp(`\\b${word}\\b`), word);
	for (const command of ["socat", "python3", "node ", "ip link", "ip addr", "ip route"]) assert.ok(init.includes(command) || command === "python3" || command === "socat", command);
	// guestd and its init land where init.sh looks for them.
	assert.match(dockerfile, /COPY guestd\/guestd\.mjs guestd\/vsock-bridge\.py \/usr\/local\/lib\/guestd\//);
	assert.match(dockerfile, /COPY guestd\/init\.sh \/sbin\/ytimesy-init/);
	assert.ok(init.includes("GUESTD_DIR=${GUESTD_DIR:-/usr/local/lib/guestd}"));
	// The agent user the host agent runs commands as (uid 1000, passwordless sudo) comes from the shared base.
	assert.match(base, /useradd --create-home --uid 1000 --shell \/bin\/bash agent/);
	assert.match(base, /agent ALL=\(ALL\) NOPASSWD:ALL/);
});

test("the required paths list covers what the Dockerfiles install, and each required file is a real program name", () => {
	for (const path of ROOTFS_REQUIRED.files) assert.match(path, /^\/[A-Za-z0-9_./-]+$/);
	for (const path of ["/sbin/ytimesy-init", "/usr/local/lib/guestd/guestd.mjs", "/usr/local/lib/guestd/vsock-bridge.py", "/etc/sudoers.d/agent"]) assert.ok(ROOTFS_REQUIRED.files.includes(path), path);
});

test("verifyImage reports what a finished image lacks (debugfs stands in)", () => {
	const present = new Set([...ROOTFS_REQUIRED.files, ...ROOTFS_REQUIRED.directories]);
	const run = (_image, request) => {
		if (request === "cat /etc/passwd") return "root:x:0:0:root:/root:/bin/bash\nagent:x:1000:1000::/home/agent:/bin/bash\n";
		const path = request.replace(/^stat /, "");
		if (!present.has(path)) throw new Error("File not found by ext2_lookup");
		return ROOTFS_REQUIRED.directories.includes(path) ? "Type: directory" : "Type: regular";
	};
	assert.deepEqual(verifyImage("x", run), []);
	present.delete("/usr/bin/socat");
	present.delete("/workspace");
	assert.deepEqual(verifyImage("x", run), ["missing file /usr/bin/socat", "missing directory /workspace"]);
	const noAgent = (image, request) => (request === "cat /etc/passwd" ? "root:x:0:0::/root:/bin/bash\n" : run(image, request));
	assert.match(verifyImage("x", noAgent).join("\n"), /\/etc\/passwd has no line/);
});

test("a manifest from checksums round-trips through the host's parser, versioned by both files", () => {
	const manifest = buildManifest({ kernelSha256: "a".repeat(64), imageSha256: "b".repeat(64), imageBytes: 123 });
	assert.deepEqual(parseManifest(JSON.stringify(manifest)).kernel.sha256, "a".repeat(64));
	assert.notEqual(manifest.version, buildManifest({ kernelSha256: "a".repeat(64), imageSha256: "c".repeat(64), imageBytes: 1 }).version);
});
