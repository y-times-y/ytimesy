import { beforeEach, expect, it, vi } from "vitest";
import { authorizedRepository } from "./github";

const api = vi.hoisted(() => ({
	request: vi.fn(),
	paginate: vi.fn(),
}));
vi.mock("@octokit/rest", () => ({
	Octokit: class {
		request = api.request;
		paginate = api.paginate;
	},
}));
vi.mock("../config", () => {
	const serverConfig = () => ({ GITHUB_APP_SLUG: "ytimesy" });
	return {
		serverConfig,
		databaseConfig: serverConfig,
		vaultConfig: serverConfig,
	};
});

const repo = {
	id: 42,
	full_name: "acme/app",
	default_branch: "main",
	private: true,
	archived: false,
	disabled: false,
};

beforeEach(() => {
	api.request.mockReset();
	api.paginate.mockReset();
});

it("proves an installation token's access with one repository read, no listing", async () => {
	api.request.mockResolvedValue({ data: repo });
	await expect(authorizedRepository("ghs_abc", 7, 42)).resolves.toEqual({
		installationId: 7,
		repositoryId: 42,
		fullName: "acme/app",
		defaultBranch: "main",
		private: true,
	});
	expect(api.request).toHaveBeenCalledTimes(1);
	expect(api.request).toHaveBeenCalledWith(
		"GET /repositories/{repository_id}",
		{
			repository_id: 42,
		},
	);
	expect(api.paginate).not.toHaveBeenCalled();
});

it("refuses a repository the installation cannot see (404)", async () => {
	api.request.mockRejectedValue(
		Object.assign(new Error("Not Found"), { status: 404 }),
	);
	await expect(authorizedRepository("ghs_abc", 7, 42)).rejects.toMatchObject({
		status: 403,
	});
});

it("refuses archived and disabled repositories", async () => {
	api.request.mockResolvedValue({ data: { ...repo, archived: true } });
	await expect(authorizedRepository("ghs_abc", 7, 42)).rejects.toMatchObject({
		status: 403,
	});
	api.request.mockResolvedValue({ data: { ...repo, disabled: true } });
	await expect(authorizedRepository("ghs_abc", 7, 42)).rejects.toMatchObject({
		status: 403,
	});
});

it("lets a rate limit through as GitHub's own error, not a refusal", async () => {
	const limited = Object.assign(new Error("rate"), { status: 403 });
	api.request.mockRejectedValue(limited);
	await expect(authorizedRepository("ghs_abc", 7, 42)).rejects.toBe(limited);
});
