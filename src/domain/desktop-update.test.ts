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

test("a newer page with the app behind offers to check, never Reload", () => {
	for (const kind of ["idle", "failed"] as const) {
		const note = desktopUpdateNote({ update: { kind }, pageNewer: true });
		expect(note?.action?.kind).toBe("check");
		expect(JSON.stringify(note)).not.toMatch(/reload/i);
	}
	expect(
		desktopUpdateNote({
			update: { kind: "downloading", version: "0.2.0" },
			pageNewer: true,
		})?.action,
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
