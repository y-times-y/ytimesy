import { expect, test } from "vitest";
import { desktopUpdateNote } from "./desktop-update";

test("a downloaded update says restart to update, with or without a newer page", () => {
	for (const pageNewer of [true, false]) {
		const note = desktopUpdateNote({
			update: { kind: "ready", version: "0.2.0" },
			pageNewer,
		});
		expect(note?.action).toEqual({
			kind: "install",
			label: "Restart to update",
		});
		expect(note?.text).not.toMatch(/reload/i);
	}
});

test("a newer page never says the app is out of date and never says Reload", () => {
	for (const kind of ["idle", "failed", "checking"] as const) {
		const note = desktopUpdateNote({ update: { kind }, pageNewer: true });
		expect(note).toBeNull();
	}
	expect(
		desktopUpdateNote({
			update: { kind: "downloading", version: "0.2.0" },
			pageNewer: true,
		}),
	).toBeNull();
});

test("nothing to say when the app is current or cannot update", () => {
	expect(
		desktopUpdateNote({ update: { kind: "idle" }, pageNewer: false }),
	).toBeNull();
	expect(
		desktopUpdateNote({ update: { kind: "checking" }, pageNewer: false }),
	).toBeNull();
	// Unpackaged / older app: no web Reload banner either, so nothing here.
	expect(
		desktopUpdateNote({ update: { kind: "off" }, pageNewer: true }),
	).toBeNull();
	expect(desktopUpdateNote({ update: null, pageNewer: true })).toBeNull();
});
