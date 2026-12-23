import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

const asked = vi.hoisted(() => [] as string[]);
const read = (name: string) => async () => {
	asked.push(name);
	return null;
};
vi.mock("./machine-size.fn", () => ({
	readMachineSizeFn: read("machine size"),
	saveMachineSizeFn: read("save"),
}));
vi.mock("./network-access.fn", () => ({
	readNetworkAccessFn: read("network"),
	saveNetworkAccessFn: read("save"),
}));
vi.mock("./training-consent.fn", () => ({
	readTrainingConsentFn: read("account training"),
	readProjectTrainingFn: read("project training"),
	saveTrainingConsentFn: read("save"),
	saveProjectTrainingFn: read("save"),
}));
vi.mock("./default-branch-push.fn", () => ({
	readDefaultBranchPushFn: read("push"),
	saveDefaultBranchPushFn: read("save"),
}));

/** The folders whose parts Settings shows. */
const FOLDERS = ["workspace", "sessions", "local-devices", "local-import"];
const SETTINGS_PART =
	/settings|sign-in|subscription|archived|referral|privacy-prompts|computer-setup|model-browser|model-connections|mcp-servers|plugins/;

it("no Settings section prints an error as it came: they go through shownError", () => {
	const raw = FOLDERS.flatMap((folder) => {
		const directory = join(process.cwd(), "src/features", folder);
		return readdirSync(directory)
			.filter(
				(file) =>
					file.endsWith(".tsx") &&
					!file.includes(".test.") &&
					SETTINGS_PART.test(file),
			)
			.filter((file) =>
				/\berror\??\.message\b|cause instanceof Error \? cause\.message/.test(
					readFileSync(join(directory, file), "utf8"),
				),
			)
			.map((file) => `${folder}/${file}`);
	});
	expect(raw).toEqual([]);
});

it("reads nothing ahead for a project that is only on a computer", async () => {
	const { prefetchSettings } = await import("./settings-prefetch");
	prefetchSettings(new QueryClient(), "local-9fb17bc19d8b32a9");
	await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0));
	expect(asked).not.toContain("machine size");
	expect(asked).not.toContain("network");
	expect(asked).not.toContain("project training");
	expect(asked).not.toContain("push");
	asked.length = 0;
	prefetchSettings(new QueryClient(), "0f0e5b1e-8a37-4f0a-9d0a-6a1f6a0c2b11");
	await vi.waitFor(() => expect(asked).toContain("machine size"));
	expect(asked).toEqual(
		expect.arrayContaining(["network", "project training", "push"]),
	);
});
