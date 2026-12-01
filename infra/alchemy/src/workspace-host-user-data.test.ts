import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WORKSPACE_HOSTS } from "./workspace-host-fleet.ts";
import { workspaceHostUserData } from "./workspace-host-user-data.ts";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", "..", path), "utf8");
const real = {
	template: read("workspace-host/user-data.sh"),
	sigv4: read("turn-box/sigv4.mjs"),
	enroll: read("workspace-host/enroll.mjs"),
	edgeUrl: "https://edge.example.test",
};

test("fills the real template: the edge URL is its only value, the enrollment code is embedded, under 16 KB", () => {
	const script = workspaceHostUserData(real);
	assert.doesNotMatch(script, /__[A-Z0-9_]+__/);
	assert.ok(Buffer.byteLength(script) < 16_000);
	assert.ok(script.includes("WORKSPACE_HOST_EDGE_URL='https://edge.example.test'"));
	assert.ok(script.includes("export function signStsRequest"));
	assert.ok(script.includes("/host/v1/enroll"));
	// No bundle URL or public key is baked in any more: the host learns both by enrolling.
	assert.doesNotMatch(script, /WORKSPACE_HOST_BUNDLE_URL=|WORKSPACE_HOST_PUBLIC_KEY='/);
	assert.doesNotMatch(script, /AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY|TUNNEL_TOKEN=ey/);
});

test("refuses changed placeholders, a non-https edge URL and a URL with a path or quote", () => {
	assert.throws(() => workspaceHostUserData({ ...real, template: "#!/bin/bash\n" }), /no longer has/);
	assert.throws(
		() => workspaceHostUserData({ ...real, template: `${real.template}\n__EXTRA__\n` }),
		/unfilled placeholder __EXTRA__/,
	);
	for (const edgeUrl of ["http://edge.example.test", "https://edge.example.test/x", "https://a'b.test", "__WORKSPACE_HOST_EDGE_URL__"])
		assert.throws(() => workspaceHostUserData({ ...real, edgeUrl }), /edge URL/);
});

test("ships the agent's and tunnel's logs to the fleet's CloudWatch log group, one stream per instance", () => {
	const script = workspaceHostUserData(real);
	assert.ok(script.includes("--unit=workspace-host --unit=workspace-host-tunnel >> /var/log/workspace-host.log"));
	// The CloudWatch agent's configuration, as the function writes it on the host.
	const body = script.slice(script.indexOf("install_log_shipping() {"), script.indexOf("\n}\n", script.indexOf("install_log_shipping() {")));
	const lines = body.split("\n").filter((line) => /^\t(local|echo)/.test(line)).map((line) => line.trim().replace(/^local /, "").replace(/ > \/opt\/cw.json$/, ""));
	const json = execFileSync("bash", ["-c", `${lines[0]}; ${lines[1]}`], { encoding: "utf8" });
	const files = JSON.parse(json).logs.logs_collected.files.collect_list;
	assert.deepEqual(files, [
		{ file_path: "/var/log/workspace-host.log", log_group_name: WORKSPACE_HOSTS.logGroup, log_stream_name: "{instance_id}" },
		{ file_path: "/var/log/cloud-init-output.log", log_group_name: WORKSPACE_HOSTS.logGroup, log_stream_name: "{instance_id}-boot" },
	]);
	// Shipping starts before the agent, so an enrollment failure is shipped too.
	assert.ok(script.indexOf("install_log_shipping ||") < script.indexOf("systemctl enable --now workspace-host\n"));
});
