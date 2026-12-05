import { expect, it } from "vitest";
import {
	composerProjectNotice,
	NO_PROJECT_NOTICE,
	NO_PROJECT_NOTICE_DESKTOP,
} from "./composer-project";

it("holds a send without a project and says to choose a repository", () => {
	expect(composerProjectNotice({})).toBe(NO_PROJECT_NOTICE);
	expect(composerProjectNotice({ selectedProjectId: "" })).toBe(
		NO_PROJECT_NOTICE,
	);
	expect(composerProjectNotice({ selectedProjectId: "p1" })).toBeNull();
});

it("names the folder step in the desktop app, where a folder is a project", () => {
	expect(composerProjectNotice({ desktop: true })).toBe(
		NO_PROJECT_NOTICE_DESKTOP,
	);
	expect(NO_PROJECT_NOTICE_DESKTOP).toMatch(/folder/);
	expect(
		composerProjectNotice({ desktop: true, selectedProjectId: "p1" }),
	).toBeNull();
	// The web keeps its line.
	expect(composerProjectNotice({ desktop: false })).toBe(NO_PROJECT_NOTICE);
});
