import { expect, it, vi } from "vitest";
import {
	forgetGitReadAuthorizationsForTests,
	GitProxyFailure,
	issueGitProxyGrant,
	proxyGithubGit,
} from "./github-git-proxy";

const SECRET = "s".repeat(48);

async function refused(authorize: () => Promise<string | null>) {
	forgetGitReadAuthorizationsForTests();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	const grant = await issueGitProxyGrant(SECRET, {
		userId: "u1",
		projectId: "00000000-0000-4000-8000-000000000001",
		owner: "you",
		name: "web",
		installationId: 1,
		access: "read",
	});
	return proxyGithubGit(
		new Request(
			"https://proxy.example.test/git/you/web.git/info/refs?service=git-upload-pack",
			{ headers: grant },
		),
		SECRET,
		authorize,
		(async () => new Response("no")) as unknown as typeof fetch,
	);
}

it("tells git to retry later when GitHub rate limited the access check", async () => {
	const response = await refused(async () => {
		throw new GitProxyFailure("repository-access", 7);
	});
	expect(response.status).toBe(429);
	expect(response.headers.get("retry-after")).toBe("7");
});

it("keeps a plain 503 for an access check that failed for another reason", async () => {
	const response = await refused(async () => {
		throw new GitProxyFailure("repository-access");
	});
	expect(response.status).toBe(503);
	expect(response.headers.get("retry-after")).toBeNull();
});
