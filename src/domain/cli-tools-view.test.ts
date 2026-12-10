import { expect, it } from "vitest";
import type { CliToolState } from "./cli-tools";
import { cliRowView } from "./cli-tools-view";

const tool = (patch: Partial<CliToolState>): CliToolState => ({
	id: "claude",
	installed: true,
	version: "2.1.300",
	method: "native",
	latest: "2.1.337",
	status: "update-available",
	canUpdate: true,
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
			id: "grok",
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

it("says plainly that Codex and Grok chats do not run their CLIs", () => {
	expect(
		cliRowView(tool({ id: "codex", status: "up-to-date" })).metaTitle,
	).toContain("Chats here do not run it");
	expect(
		cliRowView(tool({ id: "claude", status: "up-to-date" })).metaTitle,
	).toContain("run this program");
});
