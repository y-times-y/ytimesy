import { afterEach, beforeEach, expect, it, vi } from "vitest";

const allowed = vi.hoisted(() => ({ value: true }));
vi.mock("#/features/analytics/client", () => ({
	analyticsAllowed: () => allowed.value,
}));

import {
	MAX_PAGE_REPORTS,
	QUIET_FAILURES_PATH,
	reportQuietFailure,
	resetQuietFailureReports,
} from "./quiet-failure-report";

const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

function page(options: { desktop?: boolean } = {}) {
	vi.stubGlobal("window", {
		location: {
			pathname:
				"/projects/acme-app/thread/7039b1f9-2fc1-4745-ae4f-5d71685d82b1",
		},
		...(options.desktop
			? { ytimesyDesktop: { version: 99, appVersion: "0.9.4" } }
			: {}),
	});
	vi.stubGlobal("fetch", fetchMock);
}

const sent = () =>
	fetchMock.mock.calls.map(
		(call) =>
			JSON.parse(
				String(
					(call as unknown[])[1] &&
						((call as unknown[])[1] as RequestInit).body,
				),
			).events,
	);

beforeEach(() => {
	allowed.value = true;
	fetchMock.mockClear();
	resetQuietFailureReports();
});
afterEach(() => vi.unstubAllGlobals());

it("sends one small event to our own server: what was attempted, build, client, route kind", () => {
	page({ desktop: true });
	reportQuietFailure({ kind: "no-effect", control: "send" });
	expect(fetchMock).toHaveBeenCalledOnce();
	const [url, init] = fetchMock.mock.calls[0] as unknown as [
		string,
		RequestInit,
	];
	expect(url).toBe(QUIET_FAILURES_PATH);
	expect(init).toMatchObject({ method: "POST", keepalive: true });
	expect(sent()[0]).toEqual([
		{
			kind: "no-effect",
			control: "send",
			build: "development",
			client: "desktop",
			clientVersion: "0.9.4",
			routeKind: "/projects/:x/thread/:x",
		},
	]);
	expect(String(init.body)).not.toContain("acme-app");
	expect(String(init.body)).not.toContain("7039b1f9");
});

it("a browser is the web client, with no version", () => {
	page();
	reportQuietFailure({ kind: "error-toast", control: "none" });
	expect(sent()[0][0]).toMatchObject({ client: "web" });
	expect(sent()[0][0]).not.toHaveProperty("clientVersion");
});

it("sends nothing while the person's usage-report choice is off", () => {
	page({ desktop: true });
	allowed.value = false;
	reportQuietFailure({ kind: "no-effect", control: "send" });
	expect(fetchMock).not.toHaveBeenCalled();
});

it("the same failure once a minute, and at most a few per page", () => {
	page();
	reportQuietFailure({ kind: "no-effect", control: "send" }, 0);
	reportQuietFailure({ kind: "no-effect", control: "send" }, 30_000);
	expect(fetchMock).toHaveBeenCalledOnce();
	reportQuietFailure({ kind: "no-effect", control: "send" }, 61_000);
	expect(fetchMock).toHaveBeenCalledTimes(2);
	for (let i = 0; i < 100; i++)
		reportQuietFailure(
			{ kind: "page-error", error: new TypeError("x") },
			100_000 + i * 61_000,
		);
	expect(fetchMock).toHaveBeenCalledTimes(MAX_PAGE_REPORTS);
});

it("a failed send or a refused report never throws into the page", () => {
	page();
	fetchMock.mockImplementationOnce(() => {
		throw new Error("offline");
	});
	expect(() =>
		reportQuietFailure({ kind: "no-effect", control: "stop" }),
	).not.toThrow();
	expect(() => reportQuietFailure({ kind: "bogus" as never })).not.toThrow();
});
