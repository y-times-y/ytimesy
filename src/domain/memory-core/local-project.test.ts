import { describe, expect, it } from "vitest";
import { memoryProjectKey } from "../memory-layout";
import { localMemoryProject } from "./local-project";

describe("the project a local chat's notes belong to", () => {
	it("is the repository named by the origin remote, so any clone of it shares notes", () => {
		const a = localMemoryProject({
			folder: "/Users/me/code/web",
			remoteUrl: "https://github.com/Acme/Web.git",
		});
		const b = localMemoryProject({
			folder: "/Volumes/other/web-copy",
			remoteUrl: "git@github.com:acme/web.git",
		});
		expect(a.fullName).toBe("Acme/Web");
		expect(memoryProjectKey(a)).toBe("acme-web");
		expect(memoryProjectKey(b)).toBe("acme-web");
	});

	it("is the folder when there is no remote, kept apart from another folder of the same name", () => {
		const a = localMemoryProject({
			folder: "/Users/me/a/app",
			remoteUrl: null,
		});
		const b = localMemoryProject({
			folder: "/Users/me/b/app",
			remoteUrl: null,
		});
		expect(memoryProjectKey(a)).toMatch(/^local-app--\d+$/);
		expect(memoryProjectKey(a)).not.toBe(memoryProjectKey(b));
		expect(memoryProjectKey(a)).toBe(
			memoryProjectKey(
				localMemoryProject({ folder: "/Users/me/a/app/", remoteUrl: null }),
			),
		);
	});

	it("never puts a path or a credential in a folder name", () => {
		const project = localMemoryProject({
			folder: "/x/y",
			remoteUrl: "https://user:ghp_secret@github.com/acme/web.git",
		});
		expect(memoryProjectKey(project)).toBe("acme-web");
		expect(project.fullName).not.toMatch(/ghp_|user/);
	});
});
