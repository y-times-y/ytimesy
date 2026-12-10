import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	AGENT_SECRETS_DIRECTORY,
	AGENT_SECRETS_ENV_PATH,
	agentSecretsEnvFile,
	parseProjectSecretKind,
	parseProjectSecretName,
	parseProjectSecretValue,
	projectSecretsInstructions,
	REDACTED,
	redactSecretValues,
	SECRET_COMMIT_GUARD,
	SECRETS_CHECK_RULE,
	secretForms,
	secretsContextLine,
	sessionReceivesProjectSecrets,
} from "./project-secret";

describe("project secrets", () => {
	it("exports environment variables and runtime secrets, never build secrets", () => {
		expect(
			agentSecretsEnvFile([
				{ name: "OPENAI_API_KEY", value: "sk-secret'value", kind: "runtime" },
				{ name: "APP_MODE", value: "staging", kind: "environment" },
				{ name: "NPM_TOKEN", value: "npm-build-only", kind: "build" },
			]),
		).toBe(
			"export OPENAI_API_KEY='sk-secret'\\''value'\nexport APP_MODE='staging'\nYTIMESY_REDACTED_SECRETS='OPENAI_API_KEY'\n",
		);
		expect(agentSecretsEnvFile([])).toBe("# No project secrets configured.\n");
	});

	it("rejects reserved or malformed names, kinds and short runtime values", () => {
		expect(parseProjectSecretName("GH_TOKEN")).toBe("GH_TOKEN");
		expect(() => parseProjectSecretName("path")).toThrow(/uppercase/);
		expect(() => parseProjectSecretName("PATH")).toThrow(/reserved/);
		expect(() => parseProjectSecretName("YTIMESY_REDACTED_SECRETS")).toThrow(
			/reserved/,
		);
		expect(() => parseProjectSecretValue("   ")).toThrow(/required/);
		expect(() => parseProjectSecretValue("abc", "runtime")).toThrow(/at least/);
		expect(parseProjectSecretValue("abc", "environment")).toBe("abc");
		expect(() => parseProjectSecretKind("secret")).toThrow(/type/);
	});

	it("tells the agent secret names by kind, never values", () => {
		expect(projectSecretsInstructions([])).toBe("");
		const text = projectSecretsInstructions([
			{ name: "STRIPE_KEY", kind: "runtime" },
			{ name: "API_BASE", kind: "environment" },
			{ name: "NPM_TOKEN", kind: "build" },
		]);
		expect(text).toContain(": STRIPE_KEY.");
		expect(text).toContain("Environment variables: API_BASE.");
		expect(text).toContain("not set for you): NPM_TOKEN.");
		expect(text).toContain("screenshots are not redacted");
	});

	it("shows what a tested secret is, and asks for the rest to be identified only when the tool is offered", () => {
		const secrets = [
			{
				name: "AWS_ACCESS_KEY_ID",
				kind: "runtime" as const,
				description:
					"AWS user deploy-bot in us-east-2; can launch EC2, not IAM.",
			},
			{ name: "MYSTERY_KEY", kind: "runtime" as const },
		];
		const without = projectSecretsInstructions(secrets);
		expect(without).toContain(
			"AWS_ACCESS_KEY_ID (AWS user deploy-bot in us-east-2; can launch EC2, not IAM.)",
		);
		expect(without).not.toContain("Not yet identified");
		const withTool = projectSecretsInstructions(secrets, {
			describeTool: true,
		});
		expect(withTool).toContain("Not yet identified: MYSTERY_KEY.");
		expect(withTool).not.toContain("Not yet identified: AWS_ACCESS_KEY_ID");
		expect(withTool).toContain("describe_secret");
		// Nothing left to identify: no instruction.
		expect(
			projectSecretsInstructions([secrets[0] as never], { describeTool: true }),
		).not.toContain("Not yet identified");
	});

	it("redacts common encodings of a runtime value", () => {
		const secret = "sk_live_51HxQz9Ab/Cd+Ef";
		const bytes = Buffer.from(secret);
		const outputs = [
			JSON.stringify({ token: secret }),
			`https://api.test/?key=${encodeURIComponent(secret)}`,
			bytes.toString("hex"),
			bytes.toString("hex").toUpperCase(),
			bytes.toString("base64"),
			bytes.toString("base64url"),
		];
		// Inside a larger base64 blob at every byte alignment.
		for (const prefix of [0, 1, 2, 3, 4, 5])
			outputs.push(
				Buffer.concat([
					Buffer.alloc(prefix, 7),
					bytes,
					Buffer.from("trailing data"),
				]).toString("base64"),
			);
		for (const output of outputs) {
			const redacted = redactSecretValues(output, [secret]);
			expect(redacted, output).toContain(REDACTED);
		}
	});

	it("matches encodings only for longer values", () => {
		expect(secretForms("abcdef1")).toEqual(["abcdef1"]);
		expect(secretForms("abcdefgh").length).toBeGreaterThan(1);
		expect(redactSecretValues("a normal sentence", ["abcdefgh"])).toBe(
			"a normal sentence",
		);
	});

	it("redacts runtime values anywhere in tool output", () => {
		expect(
			redactSecretValues(
				{ stdout: "key=sk-live-123456 ok", lines: ["sk-live-123456"], code: 0 },
				["sk-live-123456"],
			),
		).toEqual({
			stdout: `key=${REDACTED} ok`,
			lines: [REDACTED],
			code: 0,
		});
	});

	it("refuses commits whose changes or unpushed history contain a runtime value", () => {
		const repo = mkdtempSync(join(tmpdir(), "secret-guard-"));
		const env = join(repo, "..", `${repo.split("/").pop()}.env`);
		writeFileSync(
			env,
			agentSecretsEnvFile([
				{ name: "STRIPE_KEY", value: "sk_test_abcdef123", kind: "runtime" },
			]),
		);
		const guard = SECRET_COMMIT_GUARD.replaceAll(AGENT_SECRETS_ENV_PATH, env);
		const sh = (script: string) =>
			execFileSync("bash", ["-c", script], { cwd: repo, encoding: "utf8" });
		sh(
			"git init -q && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init",
		);
		writeFileSync(join(repo, "safe.txt"), "uses process.env.STRIPE_KEY\n");
		expect(() => sh(`git add -A && ${guard}`)).not.toThrow();
		writeFileSync(join(repo, "leak.txt"), "key = sk_test_abcdef123\n");
		expect(() => sh(`git add -A && ${guard}`)).toThrow(/STRIPE_KEY/);
		expect(sh("git diff --cached --name-only")).toBe("");
	});

	it("scans only this branch's unpushed history, not other local refs", () => {
		const repo = mkdtempSync(join(tmpdir(), "secret-guard-refs-"));
		const env = join(repo, "..", `${repo.split("/").pop()}.env`);
		writeFileSync(
			env,
			agentSecretsEnvFile([
				{ name: "FLEET_CAP", value: "4242424242", kind: "runtime" },
			]),
		);
		const guard = SECRET_COMMIT_GUARD.replaceAll(AGENT_SECRETS_ENV_PATH, env);
		const sh = (script: string) =>
			execFileSync("bash", ["-c", script], { cwd: repo, encoding: "utf8" });
		const commit = "git -c user.name=t -c user.email=t@t commit -q";
		sh(`git init -q && ${commit} --allow-empty -m init`);
		// A helper's result ref snapshots files that happen to hold the value.
		sh(
			`git checkout -q -b side && echo 'cap: 4242424242' > fixture.txt && git add -A && ${commit} -m snapshot && git update-ref refs/ytimesy/agents/1 HEAD && git checkout -q - && git branch -q -D side`,
		);
		writeFileSync(join(repo, "safe.txt"), "uses process.env.FLEET_CAP\n");
		expect(() => sh(`git add -A && ${guard}`)).not.toThrow();
		// This branch's own unpushed commit still blocks the next commit.
		sh(
			`${commit} -m safe && echo 'cap 4242424242' > leak.txt && git add leak.txt && ${commit} -m leak`,
		);
		writeFileSync(join(repo, "next.txt"), "next\n");
		expect(() => sh(`git add -A && ${guard}`)).toThrow(/FLEET_CAP/);
	});
});

describe("who receives project secrets", () => {
	it("gives the builder and writers the env file, never read-only subagents", () => {
		expect(sessionReceivesProjectSecrets({})).toBe(true);
		expect(sessionReceivesProjectSecrets({ agentRole: null })).toBe(true);
		expect(sessionReceivesProjectSecrets({ agentRole: "writer" })).toBe(true);
		for (const agentRole of ["researcher", "reviewer", "checker"] as const)
			expect(sessionReceivesProjectSecrets({ agentRole })).toBe(false);
	});
});

describe("the secrets context line", () => {
	const names = [
		{ name: "GITHUB_APP_ID", kind: "runtime" as const },
		{ name: "PRODUCTION_ENV_FILE", kind: "runtime" as const },
		{ name: "NPM_TOKEN", kind: "build" as const },
	];

	it("lists names only (build secrets are not set), then the check rule, in about 100 tokens", () => {
		const line = secretsContextLine(names);
		expect(line).toContain("GITHUB_APP_ID, PRODUCTION_ENV_FILE");
		expect(line).not.toContain("NPM_TOKEN");
		expect(line).toContain("values are never shown");
		expect(line).toContain(SECRETS_CHECK_RULE);
		expect(line.length / 4).toBeLessThan(150);
	});

	it("is dropped with no secrets, and caps a long list", () => {
		expect(secretsContextLine(undefined)).toBe("");
		expect(secretsContextLine([])).toBe("");
		expect(secretsContextLine([{ name: "ONLY_BUILD", kind: "build" }])).toBe(
			"",
		);
		const many = Array.from({ length: 60 }, (_, i) => ({
			name: `S${i}`,
			kind: "runtime" as const,
		}));
		expect(secretsContextLine(many)).toContain("and 20 more");
	});

	it("the full instructions carry the same check rule", () => {
		expect(projectSecretsInstructions(names)).toContain(SECRETS_CHECK_RULE);
	});
});

it("the EC2 workspace host lets the edge write the secrets file where every turn writes it", async () => {
	const { readFileSync } = await import("node:fs");
	const host = readFileSync(
		"infra/workspace-host/workspace-common.mjs",
		"utf8",
	);
	// The host refused this path once and every EC2 turn of a project with secrets failed (2026-11-30).
	expect(host).toContain(
		`export const AGENT_SECRETS_DIRECTORY = "${AGENT_SECRETS_DIRECTORY}";`,
	);
	expect(host).toMatch(/const FILE_ROOTS = \[[^\]]*AGENT_SECRETS_DIRECTORY\]/);
});
