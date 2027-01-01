import { expect, it } from "vitest";
import type { CliToolState } from "./cli-tools";
import { cliRowView, planRows } from "./cli-tools-view";

const tool = (patch: Partial<CliToolState>): CliToolState => ({
	id: "claude",
	installed: true,
	version: "2.1.300",
	method: "native",
	latest: "2.1.337",
	status: "update-available",
	canUpdate: true,
	updatesItself: true,
	command: "claude update",
	...patch,
});

it("shows a tool that is up to date with a badge and no button", () => {
	const view = cliRowView(tool({ status: "up-to-date", version: "2.1.337" }));
	expect(view).toMatchObject({
		meta: "2.1.337",
		badge: { label: "Up to date", tone: "ok" },
	});
	expect(view.action).toBeUndefined();
});

it("shows an update with one button", () => {
	const view = cliRowView(tool({}));
	expect(view).toMatchObject({
		meta: "2.1.300 → 2.1.337",
		badge: { label: "Update available" },
		action: { label: "Update", disabled: false },
	});
	expect(view.metaTitle).toContain("Update runs: claude update");
});

it("says what to do instead, with no button, when ytimesy cannot update the copy", () => {
	const view = cliRowView(
		tool({
			method: "bundled",
			canUpdate: false,
			command: undefined,
			manual: "This copy is part of Fake. Update it from that app.",
		}),
	);
	expect(view.meta).toBe("This copy is part of Fake. Update it from that app.");
	expect(view.action).toBeUndefined();
	expect(view.badge?.label).toBe("Update available");
});

it("shows progress while an update runs, with the button off", () => {
	const view = cliRowView(tool({}), {
		busy: true,
		line: "Downloading 2.1.337",
	});
	expect(view.meta).toBe("Downloading 2.1.337");
	expect(view.action).toEqual({ label: "Updating…", disabled: true });
});

it("shows not installed with a short hint in the tooltip", () => {
	const view = cliRowView(
		tool({
			installed: false,
			version: null,
			method: null,
			status: "not-installed",
			canUpdate: false,
		}),
	);
	expect(view.meta).toBe("Not installed");
	expect(view.metaTitle).toMatch(/claude\.com/);
	expect(view.action).toBeUndefined();
});

it("claims nothing about versions it could not compare", () => {
	const view = cliRowView(tool({ status: "unknown", latest: null }));
	expect(view.badge).toBeUndefined();
	expect(view.action).toBeUndefined();
	expect(view.metaTitle).toContain("Newest version unknown");
});

it("says Claude Code updates by itself, and when it just did", () => {
	const current = tool({ status: "up-to-date", version: "2.1.358" });
	const meta = (auto?: { on: boolean; updatedTo?: string }, one = current) =>
		cliRowView(one, undefined, auto).meta;
	expect(meta({ on: true })).toBe("2.1.358 · Updates automatically");
	expect(meta({ on: true, updatedTo: "2.1.358" })).toBe(
		"2.1.358 · Updated automatically",
	);
	expect(meta({ on: false })).toBe("2.1.358");
	// An older app never does it, and says nothing about it.
	expect(meta(undefined)).toBe("2.1.358");
	expect(meta({ on: true }, { ...current, updatesItself: false })).toBe(
		"2.1.358",
	);
	// An update it left for the person keeps its button.
	expect(cliRowView(tool({}), undefined, { on: true }).action?.label).toBe(
		"Update",
	);
});

it("shows ChatGPT and Grok by sign-in only, never a version", () => {
	const logins = (login: boolean) => ({
		codexCli: { version: "0.150.0", login: false },
		grokCli: { version: "1.0.2", login },
		xaiEnvKey: false,
	});
	const metas = (...input: Parameters<typeof planRows>) =>
		planRows(...input).map((row) => row.meta);
	expect(metas({ providers: [], logins: logins(false) })).toEqual([
		"Not signed in",
		"Not signed in",
	]);
	expect(metas({ providers: ["codex", "xai"], logins: logins(true) })).toEqual([
		"Signed in",
		"Signed in",
	]);
	// Signed in with neither CLI installed.
	expect(metas({ providers: ["codex", "xai"], logins: logins(false) })).toEqual(
		["Signed in", "Connected with an xAI key"],
	);
});

it("says plainly when an update left no working copy, with the command, and only then", () => {
	const auto = { on: true, repair: "npm install -g x@latest" };
	for (const gone of [
		tool({ installed: false, version: null, status: "not-installed" }),
		tool({ version: null, status: "unknown" }),
	])
		expect(cliRowView(gone, undefined, auto)).toMatchObject({
			command: "npm install -g x@latest",
			badge: { label: "Needs repair" },
		});
	expect(cliRowView(tool({}), undefined, auto).command).toBeUndefined();
});
