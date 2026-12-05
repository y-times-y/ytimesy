import { describe, expect, it } from "vitest";
import { buildsOnEc2 } from "./environment-live";

const repo = {
	repositoryId: 1,
	fullName: "acme/app",
	branch: "main",
	installationId: 7,
	commit: "abc",
};
const one = { userId: "user", repositories: [repo] } as never;
const two = { userId: "user", repositories: [repo, repo] } as never;

describe("buildsOnEc2", () => {
	it("stays on Freestyle with the flag off, without hosts, or for more than one repository", async () => {
		expect(await buildsOnEc2(one, {})).toBe(false);
		expect(await buildsOnEc2(one, { YTIMESY_EC2_BUILDS: "1" })).toBe(false);
		expect(
			await buildsOnEc2(two, {
				YTIMESY_EC2_BUILDS: "1",
				YTIMESY_EC2_WORKSPACES: "1",
				YTIMESY_EC2_WORKSPACE_USERS: "*",
				YTIMESY_EC2_WORKSPACE_HOSTS: "http://host-a",
				YTIMESY_WORKSPACE_HOST_SIGNING_KEY: "k",
			}),
		).toBe(false);
	});
});
