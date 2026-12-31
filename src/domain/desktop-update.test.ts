import { expect, test } from "vitest";
import {
	type AppUpdateView,
	updatePrompt,
	updateStatusLine,
	updatingAfter,
} from "./desktop-update";

const ready = (
	over: Partial<Extract<AppUpdateView, { kind: "ready" }>> = {},
): AppUpdateView => ({
	kind: "ready",
	version: "0.2.0",
	forced: false,
	snoozed: false,
	chatRunning: false,
	installWhenIdle: false,
	...over,
});

test("a downloaded update asks once: Restart to update or Remind me later", () => {
	const prompt = updatePrompt({ update: ready(), asking: false });
	expect(prompt?.title).toBe("Update ready: ytimesy 0.2.0");
	expect(prompt?.primary).toEqual({
		kind: "install",
		label: "Restart to update",
	});
	expect(prompt?.secondary).toEqual({
		kind: "later",
		label: "Remind me later",
	});
	expect(JSON.stringify(prompt)).not.toMatch(/out of date|reload|check for/i);
});

test("a snoozed update says nothing until the snooze ends", () => {
	expect(
		updatePrompt({ update: ready({ snoozed: true }), asking: false }),
	).toBeNull();
});

test("a running local chat is never cut off: the person decides to wait", () => {
	const asking = updatePrompt({
		update: ready({ chatRunning: true }),
		asking: true,
	});
	expect(asking?.title).toBe(
		"A chat is still running here. Update when it finishes?",
	);
	expect(asking?.primary).toEqual({
		kind: "install-when-idle",
		label: "Update when it finishes",
	});
	expect(asking?.secondary).toEqual({ kind: "back", label: "Cancel" });
	// Once chosen, the prompt only says so and offers to cancel.
	const waiting = updatePrompt({
		update: ready({ chatRunning: true, installWhenIdle: true }),
		asking: false,
	});
	expect(waiting?.primary).toEqual({ kind: "cancel-wait", label: "Cancel" });
	expect(waiting?.secondary).toBeNull();
});

test("below the minimum version the update cannot be put off, and says why", () => {
	const prompt = updatePrompt({
		update: ready({ forced: true, snoozed: true }),
		asking: false,
	});
	expect(prompt?.primary.label).toBe("Restart to update");
	expect(prompt?.secondary).toBeNull();
	expect(prompt?.tooltip).toMatch(/security/i);
	expect(
		updatePrompt({ update: ready(), asking: false })?.tooltip ?? "",
	).not.toMatch(/security/i);
});

test("nothing downloaded, nothing to prompt: never an out-of-date note", () => {
	for (const update of [
		null,
		{ kind: "off" },
		{ kind: "idle" },
		{ kind: "current" },
		{ kind: "checking" },
		{ kind: "downloading", version: "0.2.0" },
		{ kind: "failed" },
	] as const)
		expect(updatePrompt({ update, asking: false })).toBeNull();
});

test("Settings says what a manual check found", () => {
	expect(updateStatusLine({ kind: "current" })).toBe("You're up to date");
	expect(updateStatusLine({ kind: "checking" })).toBe("Checking for updates");
	expect(updateStatusLine({ kind: "downloading", version: "0.2.0" })).toBe(
		"Downloading update",
	);
	expect(updateStatusLine(ready())).toBe("Update ready: 0.2.0");
	expect(updateStatusLine({ kind: "installing", version: "0.2.0" })).toBe(
		"Updating",
	);
	expect(updateStatusLine({ kind: "failed" })).toBe("Update failed. Try again");
	expect(updateStatusLine({ kind: "idle" })).toBeNull();
	expect(updateStatusLine({ kind: "off" })).toBeNull();
});

const required = (
	over: Partial<Extract<AppUpdateView, { kind: "required" }>> = {},
): AppUpdateView => ({
	kind: "required",
	version: "0.3.0",
	minimum: "0.3.0",
	ready: false,
	downloading: false,
	manual: false,
	chatRunning: false,
	installWhenIdle: false,
	...over,
});

test("an app below the server's minimum gets a blocking 'Update required' with Update now and no way to put it off", () => {
	const prompt = updatePrompt({ update: required(), asking: false });
	expect(prompt?.title).toBe("Update required: ytimesy 0.3.0");
	expect(prompt?.blocking).toBe(true);
	expect(prompt?.primary).toEqual({ kind: "install", label: "Update now" });
	expect(prompt?.secondary).toBeNull();
	expect(
		updatePrompt({ update: required({ downloading: true }), asking: false }),
	).toMatchObject({
		primary: { label: "Downloading…" },
		working: true,
		blocking: true,
	});
});

test("a required update waits for a running chat instead of cutting it off", () => {
	const prompt = updatePrompt({
		update: required({ installWhenIdle: true, chatRunning: true }),
		asking: false,
	});
	expect(prompt?.primary.kind).toBe("cancel-wait");
	expect(prompt?.blocking).toBe(true);
});

test("a build that cannot install says so and points to the website", () => {
	const manual = updatePrompt({
		update: { kind: "manual", version: "0.3.0", snoozed: false },
		asking: false,
	});
	expect(manual?.primary).toEqual({ kind: "install", label: "Download" });
	expect(manual?.secondary?.kind).toBe("later");
	expect(manual?.tooltip).toBe(
		"Updates need a signed build; download the new version from the website.",
	);
	expect(manual?.blocking).toBeUndefined();
	// Put off, it stays quiet; required, it cannot be.
	expect(
		updatePrompt({
			update: { kind: "manual", version: "0.3.0", snoozed: true },
			asking: false,
		}),
	).toBeNull();
	const mustDownload = updatePrompt({
		update: required({ manual: true }),
		asking: false,
	});
	expect(mustDownload?.primary.label).toBe("Download");
	expect(mustDownload?.tooltip).toContain("signed build");
});

test("Settings names a required or manual update", () => {
	expect(updateStatusLine(required())).toBe("Update required: 0.3.0");
	expect(
		updateStatusLine({ kind: "manual", version: "0.3.0", snoozed: false }),
	).toBe("Version 0.3.0 is available. Download it from the website");
});

test("a required update that is ready says Restart to update", () => {
	expect(
		updatePrompt({ update: required({ ready: true }), asking: false })?.primary,
	).toEqual({ kind: "install", label: "Restart to update" });
});

test("Updating shows from the click, and from the app's own word (its menu)", () => {
	const installing = { kind: "installing", version: "0.2.0" } as const;
	expect(updatingAfter(null, installing)).toEqual({ confirmed: true });
	expect(updatePrompt({ update: installing, asking: false })).toBeNull();
	const clicked = { confirmed: false };
	expect(updatingAfter(clicked, installing)).toEqual({ confirmed: true });
	// An app before 0.2.0-beta.11 repeats "ready" while its installer gets the
	// file, and never says "installing": the click's screen stays.
	expect(updatingAfter(clicked, ready())).toEqual(clicked);
	expect(updatingAfter(clicked, required({ ready: true }))).toEqual(clicked);
	// Nothing was clicked: no screen.
	expect(updatingAfter(null, ready())).toBeNull();
});

test("Updating goes away when the restart did not happen", () => {
	const clicked = { confirmed: false };
	expect(updatingAfter(clicked, { kind: "failed" })).toBeNull();
	expect(updatingAfter(clicked, ready({ chatRunning: true }))).toBeNull();
	expect(updatingAfter({ confirmed: true }, ready())).toBeNull();
	expect(updatingAfter(clicked, null)).toBeNull();
});

test("says beta only to someone on early access", () => {
	const update = ready({ version: "0.2.0-beta.16" });
	expect(
		updatePrompt({ update, asking: false, channel: "stable" })?.title,
	).toBe("Update ready: ytimesy 0.2.0 (build 16)");
	expect(updatePrompt({ update, asking: false, channel: "beta" })?.title).toBe(
		"Update ready: ytimesy 0.2.0-beta.16",
	);
	// Before the app has said which: never "beta".
	expect(updateStatusLine(update)).toBe("Update ready: 0.2.0 (build 16)");
});
