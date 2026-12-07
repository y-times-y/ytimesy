import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	WORKSPACE_HOST_MANIFEST_KEY,
	workspaceHostArchive,
} from "../scripts/publish-workspace-host";

const root = join(import.meta.dirname, "..");

describe("publish-workspace-host", () => {
	it("packs the agent and the runner box's signing helpers, paths kept, keyed by its sha256", async () => {
		const archive = await workspaceHostArchive(root);
		expect(archive.key).toBe(
			`workspace-host/${archive.sha256.slice(0, 32)}.tar.gz`,
		);
		expect(archive.manifest).toEqual({
			key: archive.key,
			sha256: archive.sha256,
			version: archive.sha256.slice(0, 12),
		});
		expect(WORKSPACE_HOST_MANIFEST_KEY).toBe("workspace-host/latest.json");
		const file = join(mkdtempSync(join(tmpdir(), "wh-")), "a.tar.gz");
		writeFileSync(file, archive.bytes);
		const names = execFileSync("tar", ["-tzf", file], { encoding: "utf8" })
			.split("\n")
			.filter(Boolean);
		expect(names).toContain("infra/workspace-host/server.mjs");
		expect(names).toContain("infra/workspace-host/workspaces.mjs");
		expect(names).toContain("infra/workspace-host/Dockerfile");
		expect(names).toContain("infra/claude-runner-box/server.mjs");
		// The PTY and proxy WebSockets use the lockfile's ws (a pnpm link: its files are archived).
		expect(names).toContain("node_modules/ws/package.json");
		// Tests, benchmarks and the boot-time enrollment (in the user data) stay out.
		expect(
			names.some((name) =>
				/\.test\.mjs$|bench\.mjs$|memory-backend\.mjs$/.test(name),
			),
		).toBe(false);
	});

	it("does nothing remote on a dry run, and names no default bucket", () => {
		const run = (args: string[]) =>
			execFileSync(
				process.execPath,
				["--import", "tsx", "scripts/publish-workspace-host.ts", ...args],
				{
					cwd: root,
					encoding: "utf8",
					env: { PATH: process.env.PATH ?? "" },
					stdio: ["ignore", "pipe", "pipe"],
				},
			);
		const out = run(["--dry-run"]);
		expect(out).toMatch(
			/Dry run: would publish workspace-host\/[a-f0-9]{32}\.tar\.gz/,
		);
		expect(out).toMatch(/workspace-host\/latest\.json/);
		expect(() => run([])).toThrow(/--bucket/);
	}, 60_000);
});
