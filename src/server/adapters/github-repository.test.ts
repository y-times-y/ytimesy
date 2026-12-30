import { beforeEach, expect, it, vi } from "vitest";
import {
	createAuthorizedRepository,
	githubRepositoryCreation,
	REPOSITORY_CREATION_DENIED,
} from "./github";

const api = vi.hoisted(() => ({
	create: vi.fn(),
	paginate: vi.fn(),
	addRepo: vi.fn(),
	user: vi.fn(),
	app: vi.fn(),
	repositories: vi.fn(),
}));
vi.mock("@octokit/rest", () => ({
	Octokit: class {
		repos = { createForAuthenticatedUser: api.create };
		users = { getAuthenticated: api.user };
		apps = {
			listInstallationsForAuthenticatedUser: vi.fn(),
			listInstallationReposForAuthenticatedUser: api.repositories,
			addRepoToInstallationForAuthenticatedUser: api.addRepo,
			getBySlug: api.app,
		};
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

const installation = (id: number, login: string, selection = "selected") => ({
	id,
	suspended_at: null,
	app_slug: "ytimesy",
	permissions: { contents: "write" },
	account: { login },
	repository_selection: selection,
});
beforeEach(() => {
	vi.resetAllMocks();
	api.app.mockRejectedValue({ status: 404 });
	api.create.mockResolvedValue({
		data: {
			id: 7,
			full_name: "Alice/scratch",
			default_branch: "main",
			owner: { login: "Alice" },
		},
	});
});

it("grants the new repository through the owner's installation, not an organization's", async () => {
	api.paginate.mockResolvedValue([
		installation(1, "acme"),
		installation(2, "alice"),
	]);
	const repository = await createAuthorizedRepository("token", "scratch");
	expect(repository.installationId).toBe(2);
	expect(api.addRepo).toHaveBeenCalledWith({
		installation_id: 2,
		repository_id: 7,
	});
});

it("skips the grant for all-repository installations", async () => {
	api.paginate.mockResolvedValue([installation(2, "alice", "all")]);
	await createAuthorizedRepository("token", "scratch");
	expect(api.addRepo).not.toHaveBeenCalled();
});

it("reports a failed grant instead of returning an unusable repository", async () => {
	api.paginate.mockResolvedValue([installation(2, "alice")]);
	api.addRepo.mockRejectedValue({ status: 403 });
	const failure = (await createAuthorizedRepository("token", "scratch").catch(
		(error: Response) => error,
	)) as Response;
	expect(failure.status).toBe(409);
	expect(await failure.text()).toMatch(/did not grant ytimesy access/);
});

it("uses the repository when GitHub had already granted the app what it created", async () => {
	api.paginate.mockImplementation(async (list: unknown) =>
		list === api.repositories ? [{ id: 7 }] : [installation(2, "alice")],
	);
	api.addRepo.mockRejectedValue({ status: 403 });
	expect(
		(await createAuthorizedRepository("token", "scratch")).repositoryId,
	).toBe(7);
});

it("explains when the app is installed only on other accounts", async () => {
	api.paginate.mockResolvedValue([installation(1, "acme")]);
	const failure = (await createAuthorizedRepository("token", "scratch").catch(
		(error: Response) => error,
	)) as Response;
	expect(await failure.text()).toMatch(/not installed on Alice/);
});

it("says GitHub refused to create the repository (the app lacks Administration)", async () => {
	api.create.mockRejectedValue({ status: 403 });
	const failure = (await createAuthorizedRepository("token", "scratch").catch(
		(error: Response) => error,
	)) as Response;
	expect(failure.status).toBe(409);
	expect(await failure.text()).toBe(REPOSITORY_CREATION_DENIED);
});

it("claims repository creation only with the Administration permission", async () => {
	api.user.mockResolvedValue({ data: { login: "Alice" } });
	api.paginate.mockResolvedValue([installation(2, "alice")]);
	expect(await githubRepositoryCreation("token")).toEqual({
		owner: "Alice",
		canCreate: false,
	});
	api.paginate.mockResolvedValue([
		{
			...installation(2, "alice"),
			permissions: { contents: "write", administration: "write" },
		},
	]);
	expect((await githubRepositoryCreation("token")).canCreate).toBe(true);
});

it("sends the person to approve creation once the app asks for it", async () => {
	const app = (permissions: object) =>
		api.app.mockResolvedValue({ data: { permissions } });
	api.user.mockResolvedValue({ data: { login: "Alice" } });
	const own = {
		...installation(2, "alice"),
		html_url: "https://github.com/settings/installations/2",
	};
	api.paginate.mockResolvedValue([own]);
	app({ contents: "write" });
	expect((await githubRepositoryCreation("token")).approveUrl).toBeUndefined();
	app({ contents: "write", administration: "write" });
	expect((await githubRepositoryCreation("token")).approveUrl).toBe(
		own.html_url,
	);
	// Installed nowhere of their own: installing it is the approval.
	api.paginate.mockResolvedValue([installation(1, "acme")]);
	expect((await githubRepositoryCreation("token")).approveUrl).toBe(
		"https://github.com/apps/ytimesy/installations/new",
	);
});
