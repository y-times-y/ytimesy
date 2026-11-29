import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { workspaceHostUserData } from "./workspace-host-user-data.ts";

const template = readFileSync(
	join(import.meta.dirname, "..", "..", "workspace-host", "user-data.sh"),
	"utf8",
);
const real = {
	template,
	bundleUrl: "https://example.com/workspace-host.tgz",
	publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample",
};

test("fills every placeholder of the real template, under 16 KB, with no credential", () => {
	const script = workspaceHostUserData(real);
	assert.doesNotMatch(script, /__[A-Z0-9_]+__/);
	assert.ok(Buffer.byteLength(script) < 16_000);
	assert.ok(script.includes(real.bundleUrl));
	assert.ok(script.includes(real.publicKey));
	assert.doesNotMatch(script, /AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY/);
});

test("refuses changed placeholders, a non-https URL and a private key", () => {
	assert.throws(() => workspaceHostUserData({ ...real, template: "#!/bin/bash\n" }), /no longer has/);
	assert.throws(
		() => workspaceHostUserData({ ...real, template: `${template}\n__EXTRA__\n` }),
		/unfilled placeholder __EXTRA__/,
	);
	assert.throws(() => workspaceHostUserData({ ...real, bundleUrl: "http://example.com/x" }), /https/);
	assert.throws(
		() => workspaceHostUserData({ ...real, publicKey: "-----BEGIN OPENSSH PRIVATE KEY-----" }),
		/public key/,
	);
});
