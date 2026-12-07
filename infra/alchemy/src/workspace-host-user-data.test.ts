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

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync as readText, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { embeddedSource } from "./workspace-host-user-data.ts";

const filled = (runtime?: "docker" | "firecracker") => workspaceHostUserData({ ...real, runtime });

test("embedded programs drop whole-line comments and blank lines, still parse, keep their exports, and keep URLs in strings", () => {
	for (const source of [real.sigv4, real.enroll]) {
		const slim = embeddedSource(source);
		assert.ok(slim.length < source.length);
		const file = join(mkdtempSync(join(tmpdir(), "embedded-")), "program.mjs");
		writeFileSync(file, slim);
		execFileSync("node", ["--check", file]);
		const exported = (text: string) => [...text.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((match) => match[1]);
		assert.deepEqual(exported(slim), exported(source));
	}
	assert.ok(embeddedSource(real.enroll).includes('"http://169.254.169.254"'));
});

test("the default and an explicit docker runtime fill the same script; only firecracker differs, by one word", () => {
	assert.equal(filled(), filled("docker"));
	assert.ok(filled().includes("WORKSPACE_HOST_RUNTIME='docker'"));
	assert.ok(filled("firecracker").includes("WORKSPACE_HOST_RUNTIME='firecracker'"));
	assert.equal(filled("firecracker").replace("'firecracker'", "'docker'"), filled("docker"));
	assert.throws(() => workspaceHostUserData({ ...real, runtime: "qemu" as never }), /docker or firecracker/);
	for (const runtime of ["docker", "firecracker"] as const) assert.ok(Buffer.byteLength(filled(runtime)) < 16_000, runtime);
});

test("a docker host still runs every command the script had before the Firecracker mode, in order", () => {
	const before = readText(join(import.meta.dirname, "..", "..", "workspace-host/user-data.docker-lines.fixture"), "utf8")
		.split("\n")
		.filter((line) => line !== "" && !line.startsWith("#"));
	const after = real.template.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"));
	// The lines that changed on purpose (the package list; the docker group; the unit's Docker dependency; the CloudWatch agent's CPU).
	const changed = new Map([
		["apt-get install -y --no-install-recommends ca-certificates curl gnupg openssl docker.io iptables git", "apt-get install -y --no-install-recommends ca-certificates curl gnupg openssl $DOCKER_PACKAGES iptables git"],
		["usermod -aG docker workspace-host", '[ "$WORKSPACE_HOST_RUNTIME" != docker ] || usermod -aG docker workspace-host'],
		// The unit's Docker dependency lines, now filled in only for a docker host (the sandboxed runs below prove the text).
		["After=docker.service network-online.target", "After=${DOCKER_AFTER}network-online.target"],
		["Requires=docker.service", "$DOCKER_REQUIRES"],
		// The CloudWatch agent package is the one for the host's CPU (amd64 or arm64 for a Graviton host), from dpkg.
		[
			"curl -fsSL -o /tmp/cw.deb https://amazoncloudwatch-agent.s3.amazonaws.com/ubuntu/amd64/latest/amazon-cloudwatch-agent.deb && dpkg -i /tmp/cw.deb || return 1",
			"curl -fsSL -o /tmp/cw.deb https://amazoncloudwatch-agent.s3.amazonaws.com/ubuntu/$(dpkg --print-architecture)/latest/amazon-cloudwatch-agent.deb && dpkg -i /tmp/cw.deb || return 1",
		],
	]);
	let cursor = 0;
	for (const line of before) {
		const wanted = changed.get(line) ?? line;
		const found = after.indexOf(wanted, cursor);
		assert.ok(found >= 0, `missing or out of order: ${line}`);
		cursor = found + 1;
	}
});

/** Runs the filled script with its paths moved into a temp directory and every system command a recording stub. */
function runUserData(runtime: "docker" | "firecracker") {
	const root = mkdtempSync("/tmp/user-data-"); // not under /var or /etc: the script's absolute paths are rewritten into it
	const bin = join(root, "bin");
	mkdirSync(bin);
	const log = join(root, "calls.log");
	for (const command of ["apt-get", "curl", "gpg", "dpkg", "systemctl", "openssl", "useradd", "usermod", "id", "chown", "journalctl"]) {
		const body =
			command === "id"
				? "exit 1"
				: command === "dpkg"
					? "echo amd64"
					: command === "openssl"
						? `echo "openssl $*" >> "${log}"; while [ $# -gt 0 ]; do case "$1" in -keyout|-out) : > "$2";; esac; shift; done`
						: `echo "${command} $*" >> "${log}"`;
		writeFileSync(join(bin, command), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, command), 0o755);
	}
	const script = filled(runtime)
		.replaceAll("/etc/", `${root}/etc/`)
		.replaceAll("/opt/", `${root}/opt/`)
		.replaceAll("/var/", `${root}/var/`)
		.replaceAll("/usr/share/", `${root}/usr/share/`)
		.replaceAll("/tmp/cw.deb", `${root}/cw.deb`)
		.replaceAll("| tee /dev/console", "| cat >/dev/null")
				.replace("set -euo pipefail", `set -euo pipefail\nmkdir -p ${root}/etc ${root}/opt ${root}/var/log ${root}/usr/share/keyrings ${root}/var/lib ${root}/etc/apt/sources.list.d ${root}/etc/systemd/system ${root}/etc/logrotate.d`);
	const file = join(root, "user-data.sh");
	writeFileSync(file, script);
	const result = spawnSyncBash(file, `${bin}:${process.env.PATH}`);
	return { root, calls: existsSync(log) ? readText(log, "utf8") : "", status: result.status, stderr: result.stderr };
}

import { spawnSync } from "node:child_process";
const spawnSyncBash = (file: string, path: string) => spawnSync("bash", [file], { env: { PATH: path }, encoding: "utf8" });

test("sandboxed run, docker: Docker, gVisor and the docker group are set up and the unit is the original one", () => {
	const run = runUserData("docker");
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.calls, /apt-get install -y --no-install-recommends ca-certificates curl gnupg openssl docker\.io iptables git/);
	assert.match(run.calls, /apt-get install -y runsc/);
	assert.match(run.calls, /systemctl enable docker/);
	assert.match(run.calls, /usermod -aG docker workspace-host/);
	assert.ok(!existsSync(join(run.root, "etc/systemd/system/workspace-host.service.d")));
	const unit = readText(join(run.root, "etc/systemd/system/workspace-host.service"), "utf8");
	assert.match(unit, /^After=docker\.service network-online\.target$/m);
	assert.match(unit, /^Requires=docker\.service$/m);
	assert.match(readText(join(run.root, "etc/workspace-host.env"), "utf8"), /^WORKSPACE_HOST_RUNTIME=docker$/m);
	assert.doesNotMatch(readText(join(run.root, "etc/workspace-host.env"), "utf8"), /WORKSPACE_HOST_ASG/);
});

test("sandboxed run, firecracker: no Docker or gVisor, runtime and group in the env file, a drop-in that runs host-setup as root", () => {
	const run = runUserData("firecracker");
	assert.equal(run.status, 0, run.stderr);
	assert.match(run.calls, /apt-get install -y --no-install-recommends ca-certificates curl gnupg openssl\s+iptables git/);
	assert.doesNotMatch(run.calls, /docker|runsc|gvisor/);
	const env = readText(join(run.root, "etc/workspace-host.env"), "utf8");
	assert.match(env, /^WORKSPACE_HOST_RUNTIME=firecracker$/m);
	assert.match(env, /^WORKSPACE_HOST_ASG=ytimesy-workspace-host-fc$/m);
	const dropIn = readText(join(run.root, "etc/systemd/system/workspace-host.service.d/firecracker.conf"), "utf8");
	assert.match(dropIn, /^Requires=$/m);
	// A unit that requires a missing docker.service is refused by systemd ("Unit docker.service not found"), so the
	// main unit of a Firecracker host must not mention Docker at all (found on the first real canary host, 2026-12-06).
	const unit = readText(join(run.root, "etc/systemd/system/workspace-host.service"), "utf8");
	assert.doesNotMatch(unit.split("\n").filter((line) => /^(After|Requires|Wants|BindsTo|PartOf)=/.test(line)).join("\n"), /docker/);
	assert.match(unit, /^After=network-online\.target$/m);
	assert.match(dropIn, /^User=root$/m);
	assert.match(dropIn, /^ExecStartPre=$/m);
	// The VMs run in their own scopes (firecracker-scope.mjs); the agent's unit must neither die with one of them
	// (OOMPolicy=stop is systemd's default: one OOM kill stops the whole unit) nor take them down when it stops.
	assert.match(dropIn, /^OOMPolicy=continue$/m);
	assert.match(dropIn, /^OOMScoreAdjust=-900$/m, "the kernel picks a VM before the agent");
	assert.match(dropIn, /^KillMode=process$/m, "stopping or restarting the agent leaves every VM running");
	const enrollAt = dropIn.indexOf("enroll.mjs");
	assert.ok(enrollAt > 0 && dropIn.indexOf("image/host-setup.sh") > enrollAt, "host-setup runs after enrollment (the bundle it lives in is downloaded by enrollment)");
});
