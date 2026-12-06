import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchPlan, objectUrl, parseManifest } from "./artifacts.mjs";

const hex = (c) => c.repeat(64);
const manifest = { version: "0123456789ab", kernel: { key: "workspace-host-fc/0123456789ab/vmlinux", sha256: hex("a") }, image: { key: "workspace-host-fc/0123456789ab/base.ext4.zst", sha256: hex("b"), compression: "zstd" } };

test("a manifest names a kernel and a zstd image under the host's prefix, each with a sha256", () => {
	assert.equal(parseManifest(JSON.stringify(manifest)).version, "0123456789ab");
	assert.throws(() => parseManifest(JSON.stringify({ ...manifest, kernel: { ...manifest.kernel, key: "releases/x" } })), /kernel entry/);
	assert.throws(() => parseManifest(JSON.stringify({ ...manifest, image: { ...manifest.image, sha256: "x" } })), /image entry/);
	assert.throws(() => parseManifest(JSON.stringify({ ...manifest, version: "short" })), /12-hex/);
	assert.throws(() => parseManifest(JSON.stringify({ ...manifest, image: { ...manifest.image, compression: "gzip" } })), /zstd/);
});

test("a host downloads both files for a new version and nothing for the one it has", () => {
	assert.deepEqual(fetchPlan(manifest, "0123456789ab"), []);
	const plan = fetchPlan(manifest, null);
	assert.deepEqual(plan.map((step) => [step.name, step.target, step.decompress]), [
		["kernel", "/var/lib/ytimesy-fc/images/vmlinux", false],
		["image", "/var/lib/ytimesy-fc/images/base.ext4", true],
	]);
	assert.equal(fetchPlan(manifest, "ffffffffffff").length, 2);
});

test("objects are fetched from the release bucket's regional endpoint", () => {
	assert.deepEqual(objectUrl("workspace-host-fc/a b/x"), {
		host: "ytimesy-origin-releases.s3.us-east-1.amazonaws.com",
		path: "/workspace-host-fc/a b/x",
		url: "https://ytimesy-origin-releases.s3.us-east-1.amazonaws.com/workspace-host-fc/a%20b/x",
	});
});
