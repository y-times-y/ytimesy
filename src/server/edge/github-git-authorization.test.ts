import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	kept: "me/web",
	now: "me/web",
	fresh: 0,
}));
vi.mock("../adapters/database", () => ({
	database: () => ({ query: async () => ({ rows: [{ repositoryId: 10 }] }) }),
}));
vi.mock("../auth/github-connection", () => ({
	githubAccessToken: async () => "user-token",
}));
vi.mock("../adapters/github/installation-token", () => ({
	githubInstallationAccessToken: async () => "installation-token",
}));
vi.mock("../adapters/github", () => ({
	githubClient: () => ({}),
	authorizedRepository: async () => {
		state.fresh += 1;
		return { fullName: state.now };
	},
}));
// The kept check (a minute) may still hold the name from before a rename.
vi.mock("./git-repository-access", () => ({
	gitRepositoryAccess: async () => ({ fullName: state.kept }),
}));
const { authorizeGitProxy } = await import("./github-git-authorization");

const grant = (name: string) =>
	({
		userId: "u",
		projectId: "p",
		owner: "me",
		name,
		installationId: 1,
		access: "read",
	}) as never;
beforeEach(() => {
	state.kept = "me/web";
	state.now = "me/web";
	state.fresh = 0;
});

it("lets the project's repository through without asking GitHub again", async () => {
	expect(await authorizeGitProxy(grant("web"))).toBe("installation-token");
	expect(state.fresh).toBe(0);
});

it("refuses a name that another repository took after a rename", async () => {
	state.kept = "me/web-old";
	state.now = "me/web-old";
	expect(await authorizeGitProxy(grant("web"))).toBeNull();
});

it("lets the new name through at once while the kept check still has the old one", async () => {
	state.now = "me/site";
	expect(await authorizeGitProxy(grant("site"))).toBe("installation-token");
	expect(state.fresh).toBe(1);
});
