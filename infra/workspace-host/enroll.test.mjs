// enroll.mjs against a fake IMDS and a fake edge (no network, no root).
// Run: node --test infra/workspace-host/enroll.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { enrollWorkspaceHost, WORKSPACE_HOST_AUDIENCE } from "./enroll.mjs";

const EDGE = "https://edge.example.test";
const bundleBytes = Buffer.from("not really a tarball");
const sha = (data) => createHash("sha256").update(data).digest("hex");

function fakeWorld({ bundleSha = sha(bundleBytes), bundleUrl = `${EDGE}/host/v1/bundle`, enrollFailures = 0 } = {}) {
	const seen = [];
	let enrollCalls = 0;
	const answer = (status, body) =>
		new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
	const fetcher = async (url, init = {}) => {
		const method = init.method ?? "GET";
		const headers = Object.fromEntries(new Headers(init.headers).entries());
		seen.push({ url: String(url), method, headers, body: init.body });
		const at = String(url);
		if (at === "http://169.254.169.254/latest/api/token" && method === "PUT") return answer(200, "imds-token");
		if (at.startsWith("http://169.254.169.254/")) {
			if (headers["x-aws-ec2-metadata-token"] !== "imds-token") return answer(401, "");
			if (at.endsWith("/iam/security-credentials/")) return answer(200, "ytimesy-workspace-host\n");
			if (at.endsWith("/iam/security-credentials/ytimesy-workspace-host"))
				return answer(200, { AccessKeyId: "ASIAEXAMPLE", SecretAccessKey: "secret", Token: "session-token" });
			if (at.endsWith("/instance-id")) return answer(200, "i-0123456789abcdef0");
		}
		if (at === `${EDGE}/host/v1/enroll` && method === "POST") {
			enrollCalls++;
			if (enrollCalls <= enrollFailures) return answer(503, { error: "full" });
			return answer(200, {
				hostId: "0b8f6a52-4c0e-4f7a-9d1e-2a3b4c5d6e7f",
				slot: 3,
				hostname: "host-3.ws.example.test",
				tunnelToken: "tunnel-token-value",
				edgePublicKey: "MCowBQYDK2VwAyEA" + "A".repeat(43) + "=",
				bundleUrl,
				heartbeatUrl: `${EDGE}/host/v1/heartbeat`,
				grant: "ytwh1.payload.signature",
			});
		}
		if (at === bundleUrl && method === "GET") {
			if (headers.authorization !== "Bearer ytwh1.payload.signature") return answer(401, "");
			return answer(200, { url: "https://r2.example.test/workspace-host/abc.tar.gz?sig", sha256: bundleSha, version: "abc123" });
		}
		if (at === "https://r2.example.test/workspace-host/abc.tar.gz?sig") return new Response(bundleBytes);
		return answer(404, "");
	};
	return { fetcher, seen };
}

function paths() {
	const dir = mkdtempSync(join(tmpdir(), "enroll-"));
	return {
		dir,
		app: join(dir, "app"),
		agentEnv: join(dir, "agent.env"),
		tunnelEnv: join(dir, "tunnel.env"),
		publicKey: join(dir, "edge-public-key"),
		tunnelUnit: join(dir, "workspace-host-tunnel.service"),
		download: join(dir, "bundle.tar.gz"),
	};
}

function recorder({ cloudflaredInstalled = false } = {}) {
	const commands = [];
	const run = async (command, args) => {
		commands.push([command, ...args].join(" "));
		if (command === "sh" && args.join(" ").includes("command -v cloudflared") && !cloudflaredInstalled)
			throw new Error("not installed");
	};
	return { run, commands };
}

const quiet = { log() {}, error() {} };

describe("enrollWorkspaceHost", () => {
	it("signs GetCallerIdentity with the instance role for the workspace host audience and writes root-only files", async () => {
		const world = fakeWorld();
		const where = paths();
		const { run, commands } = recorder();
		const result = await enrollWorkspaceHost({
			edgeUrl: EDGE,
			fetcher: world.fetcher,
			paths: where,
			run,
			now: () => new Date("2026-11-29T12:00:00Z"),
			log: quiet,
		});
		assert.deepEqual(result, { hostId: "0b8f6a52-4c0e-4f7a-9d1e-2a3b4c5d6e7f", slot: 3, version: "abc123" });

		const enroll = world.seen.find((request) => request.url === `${EDGE}/host/v1/enroll`);
		const signed = JSON.parse(enroll.body).headers;
		assert.equal(WORKSPACE_HOST_AUDIENCE, "ytimesy-workspace-host-edge");
		assert.equal(signed["x-ytimesy-audience"], "ytimesy-workspace-host-edge");
		assert.equal(signed["x-amz-date"], "20261129T120000Z");
		assert.equal(signed["x-amz-security-token"], "session-token");
		assert.match(signed.authorization, /^AWS4-HMAC-SHA256 Credential=ASIAEXAMPLE\/20261129\/us-east-1\/sts\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token;x-ytimesy-audience, Signature=[0-9a-f]{64}$/);
		// Only the signature headers leave the host: never the secret key.
		assert.doesNotMatch(enroll.body, /"secret"|SecretAccessKey/);

		for (const file of [where.agentEnv, where.tunnelEnv, where.publicKey])
			assert.equal(statSync(file).mode & 0o777, 0o600, file);
		assert.equal(readFileSync(where.tunnelEnv, "utf8"), "TUNNEL_TOKEN=tunnel-token-value\n");
		const agent = readFileSync(where.agentEnv, "utf8");
		assert.match(agent, /^WORKSPACE_HOST_PUBLIC_KEY=MCowBQYDK2VwAyEA/m);
		assert.match(agent, /^WORKSPACE_HOST_HEARTBEAT_URL=https:\/\/edge\.example\.test\/host\/v1\/heartbeat$/m);
		assert.match(agent, /^WORKSPACE_HOST_GRANT=ytwh1\.payload\.signature$/m);
		assert.match(agent, /^WORKSPACE_HOST_LISTEN=127\.0\.0\.1$/m);
		assert.doesNotMatch(agent, /TUNNEL_TOKEN/);

		const unit = readFileSync(where.tunnelUnit, "utf8");
		assert.match(unit, new RegExp(`EnvironmentFile=${where.tunnelEnv}`));
		assert.match(unit, /ExecStart=\/usr\/bin\/cloudflared --no-autoupdate tunnel run/);
		assert.doesNotMatch(unit, /tunnel-token-value/);

		assert.ok(commands.some((line) => line.includes("pkg.cloudflare.com")), "installs cloudflared from Cloudflare's apt repository");
		assert.ok(commands.includes("apt-get install -y cloudflared"));
		assert.ok(commands.includes(`tar -xzf ${where.download} -C ${where.app}`));
		assert.ok(commands.includes("systemctl daemon-reload"));
		assert.ok(commands.includes("systemctl enable workspace-host-tunnel"));
		assert.ok(commands.includes("systemctl restart workspace-host-tunnel"));
	});

	it("skips the install when cloudflared is there, and restarts the tunnel only when its token changed", async () => {
		const where = paths();
		const first = recorder({ cloudflaredInstalled: true });
		await enrollWorkspaceHost({ edgeUrl: EDGE, fetcher: fakeWorld().fetcher, paths: where, run: first.run, log: quiet });
		assert.ok(!first.commands.some((line) => line.includes("apt-get install -y cloudflared")));
		const second = recorder({ cloudflaredInstalled: true });
		await enrollWorkspaceHost({ edgeUrl: EDGE, fetcher: fakeWorld().fetcher, paths: where, run: second.run, log: quiet });
		assert.ok(!second.commands.includes("systemctl restart workspace-host-tunnel"));
		assert.ok(second.commands.includes("systemctl start workspace-host-tunnel"));
	});

	it("retries while the edge has no free slot", async () => {
		const world = fakeWorld({ enrollFailures: 2 });
		const { run } = recorder({ cloudflaredInstalled: true });
		const result = await enrollWorkspaceHost({ edgeUrl: EDGE, fetcher: world.fetcher, paths: paths(), run, retryMs: 0, log: quiet });
		assert.equal(result.slot, 3);
		assert.equal(world.seen.filter((request) => request.url.endsWith("/host/v1/enroll")).length, 3);
	});

	it("refuses a bundle whose checksum does not match, and a bundle link off the edge", async () => {
		const { run } = recorder({ cloudflaredInstalled: true });
		await assert.rejects(
			enrollWorkspaceHost({ edgeUrl: EDGE, fetcher: fakeWorld({ bundleSha: "0".repeat(64) }).fetcher, paths: paths(), run, retries: 1, log: quiet }),
			/checksum/,
		);
		const elsewhere = fakeWorld({ bundleUrl: "https://attacker.example/host/v1/bundle" });
		await assert.rejects(
			enrollWorkspaceHost({ edgeUrl: EDGE, fetcher: elsewhere.fetcher, paths: paths(), run, retries: 1, log: quiet }),
			/edge/,
		);
		// The grant was never sent off the edge.
		assert.ok(!elsewhere.seen.some((request) => request.url.startsWith("https://attacker.example")));
	});
});
