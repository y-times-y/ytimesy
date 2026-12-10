import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ORIGIN, ORIGIN_REGION } from "./origin-fleet.ts";
import { originUserData } from "./origin-user-data.ts";

const template = readFileSync(join(import.meta.dirname, "..", "..", "origin", "user-data.sh"), "utf8");
const real = {
	template,
	region: ORIGIN_REGION,
	bucket: ORIGIN.bucket,
	ssmPrefix: ORIGIN.ssmPrefix,
	logGroup: ORIGIN.logGroup,
	webPort: ORIGIN.webPort,
	edgePort: ORIGIN.edgePort,
	keepReleases: ORIGIN.keepReleases,
};

test("fills the real template: names and ports in, no placeholder left, under 16 KB, no credential", () => {
	const script = originUserData(real);
	assert.doesNotMatch(script, /__[A-Z0-9_]+__/);
	assert.ok(Buffer.byteLength(script) < 16_000);
	assert.ok(script.includes(`RELEASE_BUCKET='${ORIGIN.bucket}'`));
	assert.ok(script.includes(`SSM_PREFIX='${ORIGIN.ssmPrefix}'`));
	assert.ok(script.includes(`--name '${ORIGIN.ssmPrefix}/tunnel-token'`));
	assert.ok(script.includes(`Environment=PORT=${ORIGIN.webPort}`));
	assert.ok(script.includes(`Environment=ORIGIN_PORT=${ORIGIN.edgePort}`));
	assert.ok(script.includes(`http://127.0.0.1:${ORIGIN.edgePort}/healthz`));
	assert.doesNotMatch(script, /AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY|TUNNEL_TOKEN=ey|--token /);
});

test("the rendered script and the scripts it writes are valid bash", () => {
	const script = originUserData(real);
	execFileSync("bash", ["-n"], { input: script });
	for (const name of ["ytimesy-origin-update", "ytimesy-origin-tunnel-env"]) {
		const start = script.indexOf(`> /usr/local/sbin/${name} <<'SCRIPT'\n`);
		assert.ok(start > 0, `${name} is written`);
		const body = script.slice(script.indexOf("\n", start) + 1, script.indexOf("\nSCRIPT\n", start));
		execFileSync("bash", ["-n"], { input: body });
	}
});

test("runs the edge origin and the web server as separate systemd units on localhost, the tunnel as its own", () => {
	const script = originUserData(real);
	assert.ok(script.includes("ExecStart=/usr/local/bin/node /opt/ytimesy/current/origin.mjs"));
	assert.ok(script.includes("ExecStart=/usr/local/bin/node /opt/ytimesy/current/output/server/index.mjs"));
	assert.ok(script.includes("ExecStart=/usr/bin/cloudflared --no-autoupdate tunnel run"));
	assert.equal(script.match(/Environment=(HOST|ORIGIN_HOST)=127\.0\.0\.1/g)?.length, 2);
	// The token and settings sit on tmpfs, never in the unit or the user data.
	assert.ok(script.includes("EnvironmentFile=-/run/ytimesy-cloudflared.env"));
	assert.ok(script.includes("EnvironmentFile=/run/ytimesy-origin.env"));
	// A graceful stop: SIGTERM, then time to drain.
	assert.equal(script.match(/KillSignal=SIGTERM/g)?.length, 2);
	// Applying a release: checksum, health check, rollback, remembered failure.
	for (const part of ["sha256sum", "healthy()", "rolled back to", '> "$ROOT/bad"', "pnpm install --prod --frozen-lockfile"])
		assert.ok(script.includes(part), part);
});

test("the settings writer turns SSM JSON into a systemd env file that keeps newlines and quotes", () => {
	const script = originUserData(real);
	const start = script.indexOf("\t| node -e '");
	const end = script.indexOf("' \"$PREFIX/env/\"", start);
	const program = script.slice(start + "\t| node -e '".length, end);
	const prefix = `${ORIGIN.ssmPrefix}/env/`;
	const output = execFileSync("node", ["-e", program, prefix], {
		input: JSON.stringify({
			Parameters: [
				{ Name: `${prefix}A_B`, Value: "plain" },
				{ Name: `${prefix}PEM`, Value: 'line "one"\nline two\\' },
			],
		}),
		encoding: "utf8",
	});
	assert.equal(output, 'A_B="plain"\nPEM="line \\"one\\"\\nline two\\\\"\n');
	assert.throws(() =>
		execFileSync("node", ["-e", program, prefix], {
			input: JSON.stringify({ Parameters: [{ Name: `${prefix}bad name`, Value: "x" }] }),
			stdio: "pipe",
		}),
	);
});

test("refuses changed placeholders and values the script cannot quote", () => {
	assert.throws(() => originUserData({ ...real, template: "#!/bin/bash\n" }), /no longer has/);
	assert.throws(() => originUserData({ ...real, template: `${template}\n__EXTRA__\n` }), /unfilled placeholder __EXTRA__/);
	assert.throws(() => originUserData({ ...real, ssmPrefix: "/a b" }), /SSM prefix/);
	assert.throws(() => originUserData({ ...real, ssmPrefix: "/ytimesy/origin/" }), /SSM prefix/);
	assert.throws(() => originUserData({ ...real, bucket: "UPPER_case" }), /bucket/);
	assert.throws(() => originUserData({ ...real, region: "us-east" }), /region/);
	assert.throws(() => originUserData({ ...real, edgePort: real.webPort }), /differ/);
	assert.throws(() => originUserData({ ...real, webPort: 80 }), /ports/);
	assert.throws(() => originUserData({ ...real, keepReleases: 1 }), /at least 2/);
});
