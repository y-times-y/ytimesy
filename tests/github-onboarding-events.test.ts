import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	capture: vi.fn(),
	requireUser: vi.fn(),
	finish: vi.fn(),
	start: vi.fn(),
	token: vi.fn(),
	installed: vi.fn(),
}));
vi.mock("../src/server/adapters/github", () => ({
	githubAppInstalled: mocks.installed,
	githubInstallationUrl: () =>
		"https://github.com/apps/ytimesy/installations/new",
}));
vi.mock("../src/server/adapters/analytics", () => ({
	captureServerAnalytics: mocks.capture,
}));
vi.mock("../src/server/auth/auth", () => ({ requireUser: mocks.requireUser }));
vi.mock("../src/server/config", () => ({
	serverConfig: () => ({ APP_URL: "https://ytimesy.com" }),
}));
vi.mock("../src/server/http", () => ({
	endpoint: async (run: () => Promise<unknown>) => Response.json(await run()),
	requireSameOrigin: () => undefined,
}));
vi.mock("../src/server/auth/github-connection", async () => {
	class GithubConnectionFailure extends Error {
		constructor(readonly reason: string) {
			super(reason);
		}
	}
	return {
		GithubConnectionFailure,
		finishGithubConnection: mocks.finish,
		githubAccessToken: mocks.token,
		startGithubConnection: mocks.start,
	};
});

type Handler = (input: { request: Request }) => Promise<Response>;
async function handler(path: string, method: "GET" | "POST") {
	const { Route } = await import(path);
	return (Route.options.server.handlers as Record<string, Handler>)[method];
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.requireUser.mockResolvedValue({ id: "user-1" });
	mocks.finish.mockResolvedValue(undefined);
	mocks.token.mockResolvedValue("token");
	mocks.installed.mockResolvedValue(true);
	mocks.start.mockResolvedValue("https://github.com/login/oauth/authorize?x");
});

it("records the start of a GitHub connection", async () => {
	const post = await handler("../src/routes/api/github/connect", "POST");
	const response = await post({
		request: new Request("https://ytimesy.com/api/github/connect", {
			method: "POST",
		}),
	});
	expect(await response.json()).toEqual({
		url: "https://github.com/login/oauth/authorize?x",
	});
	expect(mocks.capture).toHaveBeenCalledWith(
		"user-1",
		"github_connect_started",
		{},
		expect.objectContaining({ key: expect.any(String) }),
	);
});

it("records how the GitHub connection finished, keeping the redirect unchanged", async () => {
	const get = await handler("../src/routes/api/github/callback", "GET");
	const callback = (query: string) =>
		get({
			request: new Request(`https://ytimesy.com/api/github/callback?${query}`),
		});
	const outcomes = () => mocks.capture.mock.calls.map((call) => call[2]);

	let response = await callback("state=s&code=c");
	expect(response.headers.get("location")).toBe(
		"https://ytimesy.com/?addProject=1",
	);
	response = await callback("error=access_denied");
	expect(response.headers.get("location")).toContain("connection=denied");
	mocks.finish.mockRejectedValueOnce(new Error("boom"));
	await callback("state=s&code=c");
	expect(outcomes()).toEqual([
		{ outcome: "connected" },
		{ outcome: "denied" },
		{ outcome: "failed" },
	]);
	expect(mocks.capture.mock.calls[0][1]).toBe("github_connect_finished");

	// Not signed in: the same "failed" redirect as before, and nothing recorded.
	mocks.capture.mockClear();
	mocks.requireUser.mockRejectedValueOnce(new Error("Unauthorized"));
	response = await callback("state=s&code=c");
	expect(response.headers.get("location")).toContain("connection=failed");
	expect(mocks.capture).not.toHaveBeenCalled();
});

const APP_STATE = `app.${"s".repeat(43)}`;

it("starts a connection for the phone app only when it asks", async () => {
	const post = await handler("../src/routes/api/github/connect", "POST");
	const start = (body: unknown) =>
		post({
			request: new Request("https://ytimesy.com/api/github/connect", {
				method: "POST",
				body: JSON.stringify(body),
			}),
		});
	await start({});
	await start({ handBack: "app" });
	expect(mocks.start.mock.calls).toEqual([
		["user-1", { fromApp: false }],
		["user-1", { fromApp: true }],
	]);
});

it("hands GitHub's answer to the phone app without finishing in the browser", async () => {
	const get = await handler("../src/routes/api/github/callback", "GET");
	const location = async (query: Record<string, string>) =>
		(
			await get({
				request: new Request(
					`https://ytimesy.com/api/github/callback?${new URLSearchParams(query)}`,
				),
			})
		).headers.get("location");
	expect(await location({ state: APP_STATE, code: "c&d" })).toBe(
		`ytimesy://github?state=${APP_STATE}&code=c%26d`,
	);
	expect(await location({ state: APP_STATE, error: "access_denied" })).toBe(
		`ytimesy://github?state=${APP_STATE}&error=denied`,
	);
	// The browser's own session is never used, whoever it belongs to.
	expect(mocks.requireUser).not.toHaveBeenCalled();
	expect(mocks.finish).not.toHaveBeenCalled();
	// Only the app's exact marker leaves the web.
	expect(await location({ state: "app.short", code: "c" })).toContain(
		"https://ytimesy.com/",
	);
});

it("finishes the phone app's connection with the app's own session", async () => {
	const post = await handler("../src/routes/api/github/callback", "POST");
	const finish = (body: unknown) =>
		post({
			request: new Request("https://ytimesy.com/api/github/callback", {
				method: "POST",
				body: JSON.stringify(body),
			}),
		});
	const response = await finish({ state: APP_STATE, code: "c" });
	expect(await response.json()).toEqual({
		connected: true,
		installUrl: null,
	});
	expect(mocks.finish).toHaveBeenCalledWith("user-1", APP_STATE, "c");
	expect(mocks.capture.mock.calls[0]?.[2]).toEqual({ outcome: "connected" });

	// A state the web app started is not the phone's to finish.
	mocks.finish.mockClear();
	await expect(finish({ state: "s", code: "c" })).rejects.toThrow();
	expect(mocks.finish).not.toHaveBeenCalled();
	mocks.requireUser.mockRejectedValueOnce(new Error("Unauthorized"));
	await expect(finish({ state: APP_STATE, code: "c" })).rejects.toThrow();
	expect(mocks.finish).not.toHaveBeenCalled();
});

it("goes straight on to installing the app when it is installed nowhere", async () => {
	mocks.installed.mockResolvedValue(false);
	const get = await handler("../src/routes/api/github/callback", "GET");
	const callback = (query: string) =>
		get({
			request: new Request(`https://ytimesy.com/api/github/callback?${query}`),
		}).then((response) => response.headers.get("location"));
	expect(await callback("state=s&code=c")).toBe(
		"https://github.com/apps/ytimesy/installations/new?state=web",
	);
	// A failed connection comes back to say so, never on to another page.
	expect(await callback("error=access_denied")).toContain("connection=denied");
	const post = await handler("../src/routes/api/github/callback", "POST");
	const answer = await post({
		request: new Request("https://ytimesy.com/api/github/callback", {
			method: "POST",
			body: JSON.stringify({ state: APP_STATE, code: "c" }),
		}),
	});
	expect(await answer.json()).toEqual({
		connected: true,
		installUrl: "https://github.com/apps/ytimesy/installations/new?state=app",
	});
	// GitHub cannot say: back to the app, which offers the step again.
	mocks.installed.mockRejectedValue(new Error("down"));
	expect(await callback("state=s&code=c")).toBe(
		"https://ytimesy.com/?addProject=1",
	);
});

it("an installation leads back to the app it was opened from, never the front page", async () => {
	const get = await handler("../src/routes/api/github/installed", "GET");
	const installed = (query: string) =>
		get({
			request: new Request(`https://ytimesy.com/api/github/installed?${query}`),
		}).then((response) => response.headers.get("location"));
	const done = "installation_id=5&setup_action=install";
	expect(await installed(`${done}&state=web`)).toBe(
		"https://ytimesy.com/?addProject=1",
	);
	expect(await installed(`${done}&state=app`)).toBe(
		"ytimesy://github?installed=1",
	);
	expect(await installed(`${done}&state=desktop`)).toBe(
		"https://ytimesy.com/github-connected?from=desktop",
	);
	mocks.requireUser.mockRejectedValue(new Error("Unauthorized"));
	expect(await installed(done)).toBe("https://ytimesy.com/github-connected");
	// Sent to the connection's own address instead: the same way back.
	const callback = await handler("../src/routes/api/github/callback", "GET");
	const response = await callback({
		request: new Request(
			`https://ytimesy.com/api/github/callback?code=c&${done}&state=app`,
		),
	});
	expect(response.headers.get("location")).toBe(
		`https://ytimesy.com/api/github/installed?code=c&${done}&state=app`,
	);
});
