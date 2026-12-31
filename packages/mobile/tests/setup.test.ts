import { describe, expect, it } from "vitest";
import { appGithubHandBack, appGithubState } from "#/domain/github-connection-callback";
import { redirectSystemPath } from "@/app/+native-intent";
import type { Project } from "@/lib/chats";
import { askedState, githubCode, madeMeanwhile, newRepositories, newRepositoryUrl, repositoryName } from "@/lib/setup";

const state = appGithubState("s".repeat(43));
const other = appGithubState("o".repeat(43));
/** The address the server really sends the browser to. */
const answer = (query: Record<string, string>) =>
	appGithubHandBack(new URLSearchParams(query)) ?? "";

describe("connecting GitHub from the phone", () => {
	it("reads the code of the connection this phone started", () => {
		expect(askedState(`https://github.com/login/oauth/authorize?client_id=x&state=${state}&y=1`)).toBe(state);
		expect(githubCode(answer({ state, code: "a+b&c/ d" }), state)).toBe("a+b&c/ d");
	});
	it("refuses another connection's answer", () => {
		expect(() => githubCode(answer({ state: other, code: "c" }), state)).toThrow("expired");
		expect(() => githubCode(`https://evil.test/?state=${state}&code=c`, state)).toThrow("could not be connected");
	});
	it("says when access was cancelled", () => {
		expect(() => githubCode(answer({ state, error: "access_denied" }), state)).toThrow("canceled");
	});
	it("does not open GitHub on a server that cannot answer the app", () => {
		expect(() => askedState("https://github.com/login/oauth/authorize?state=web")).toThrow("not available");
	});
	it("the way back is not a screen", () => {
		expect(redirectSystemPath({ path: "ytimesy://github?state=a", initial: false })).toBeNull();
		expect(redirectSystemPath({ path: "ytimesy://sign-in?code=a", initial: true })).toBe("/");
		expect(redirectSystemPath({ path: "ytimesy://pulls", initial: false })).toBe("ytimesy://pulls");
	});
});

describe("choosing what to work on", () => {
	const repository = (repositoryId: number, fullName: string) => ({ repositoryId, fullName, installationId: 1, defaultBranch: "main" });
	const all = [repository(3, "acme/zeta"), repository(1, "acme/web"), repository(2, "acme/api")];
	const project = { id: "p", fullName: "acme/web", branch: "main", repositoryId: 1, installationId: 1 } as Project;
	it("lists repositories that are not projects yet, by name", () => {
		expect(newRepositories(all, [project], "").map((r) => r.fullName)).toEqual(["acme/api", "acme/zeta"]);
		expect(newRepositories(all, [], "ZE").map((r) => r.fullName)).toEqual(["acme/zeta"]);
	});
	it("a repository inside a project of several can still be its own", () => {
		const group = { ...project, repositories: [1, 2].map((id) => ({ repositoryId: id, installationId: 1, fullName: `r${id}`, branch: "main" })) };
		expect(newRepositories(all, [group], "")).toHaveLength(3);
	});
	it("turns what a person types into a repository name", () => {
		expect(repositoryName(" My new app ")).toBe("My-new-app");
		expect(repositoryName("  ")).toBeNull();
		expect(repositoryName("café")).toBeNull();
	});
	it("finds the repository just made on GitHub, never one that was there", () => {
		const made = repository(9, "me/My-App");
		expect(newRepositoryUrl("my-app")).toBe("https://github.com/new?visibility=private&name=my-app");
		expect(madeMeanwhile(all, [...all, made], "my-app")).toBe(made);
		expect(madeMeanwhile(all, all, "web")).toBeNull();
		expect(madeMeanwhile(all, [...all, repository(10, "me/not-my-app")], "my-app")).toBeNull();
	});
});
