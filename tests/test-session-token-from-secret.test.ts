import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { testSessionTokenFromSecret } from "../scripts/test-session-token-from-secret";
import { deriveTestSessionToken } from "../src/domain/test-account";

const root = "r".repeat(40);
const folder = mkdtempSync(join(tmpdir(), "test-key-"));
const output = join(folder, "output");
afterEach(() => rmSync(output, { force: true }));

const run = (secret: string) =>
	execFileSync(
		process.execPath,
		["--import", "tsx", "scripts/test-session-token-from-secret.ts"],
		{
			encoding: "utf8",
			env: {
				PATH: process.env.PATH,
				PRODUCTION_ENV_FILE: secret,
				GITHUB_OUTPUT: output,
			},
		},
	);

describe("the test account's key from the production env file", () => {
	it("is the token the deploy stores the hash of, quoted or not, on one line or many", () => {
		const token = deriveTestSessionToken(root, "1");
		for (const text of [
			`APP_URL=https://x.test\nBETTER_AUTH_SECRET=${root}\n`,
			`BETTER_AUTH_SECRET="${root}" # signing APP_URL=https://x.test`,
		])
			expect(testSessionTokenFromSecret(text)).toBe(token);
	});

	it("follows a revoked version", () => {
		expect(
			testSessionTokenFromSecret(
				`BETTER_AUTH_SECRET=${root}\nYTIMESY_TEST_SESSION_TOKEN_VERSION=2`,
			),
		).toBe(deriveTestSessionToken(root, "2"));
	});

	it("is absent without a usable signing key", () => {
		expect(testSessionTokenFromSecret("")).toBeNull();
		expect(testSessionTokenFromSecret("BETTER_AUTH_SECRET=short")).toBeNull();
	});

	it("masks the token before anything else and never shows the signing key", () => {
		const token = deriveTestSessionToken(root, "1");
		const log = run(`BETTER_AUTH_SECRET=${root}`);
		expect(log.split("\n")[0]).toBe(`::add-mask::${token}`);
		expect(log.split(token)).toHaveLength(2);
		expect(log).not.toContain(root);
		expect(readFileSync(output, "utf8")).toBe(`token=${token}\n`);
	});

	it("the watch-only workflow cannot roll back: observe-only, and no Cloudflare or AWS access", () => {
		const text = readFileSync(".github/workflows/live-check.yml", "utf8");
		expect(text).toContain("--observe-only");
		expect(text).not.toMatch(/secrets\.(AWS_|CLOUDFLARE_)/);
		// The step that drives the browser never holds the env file.
		expect(text.split("name: Drive the live site")[1]).not.toContain(
			"PRODUCTION_ENV_FILE",
		);
	});
});
