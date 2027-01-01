import { afterEach, expect, test, vi } from "vitest";
import { phoneAppUpdate } from "./phone-app-update";

const ask = (headers: Record<string, string>) =>
	phoneAppUpdate(
		new Request("https://ytimesy.com/api/phone/app-update", { headers }),
	);
const PHONE = {
	accept: "multipart/mixed,application/expo+json,application/json",
	"expo-platform": "android",
	"expo-protocol-version": "1",
	"expo-runtime-version": "abc",
};
const upstream = (response: Response) => {
	const fetched = vi.fn(async (_url: string, _init: RequestInit) => response);
	vi.stubGlobal("fetch", fetched);
	return fetched;
};
afterEach(() => vi.unstubAllGlobals());

test("the question goes on with only what an update needs", async () => {
	const fetched = upstream(new Response(null, { status: 204 }));
	await ask({
		...PHONE,
		cookie: "session=secret",
		authorization: "Bearer secret",
		"x-forwarded-for": "1.2.3.4",
		"expo-channel-name": "someone-elses",
	});
	const [url, init] = fetched.mock.calls[0];
	expect(url).toMatch(/^https:\/\/u\.expo\.dev\/[0-9a-f-]{36}$/);
	expect(Object.fromEntries(new Headers(init.headers))).toEqual({
		...PHONE,
		"expo-channel-name": "production",
	});
});

test("the answer comes back as it is, never kept by a cache", async () => {
	upstream(
		new Response("--b\r\nmanifest", {
			headers: {
				"content-type": "multipart/mixed; boundary=b",
				"expo-protocol-version": "1",
				"expo-manifest-filters": "",
				"expo-sfv-version": "0",
				"set-cookie": "a=b",
			},
		}),
	);
	const response = await ask(PHONE);
	expect(response.status).toBe(200);
	expect(await response.text()).toBe("--b\r\nmanifest");
	expect(Object.fromEntries(response.headers)).toEqual({
		"cache-control": "private, no-store",
		"content-type": "multipart/mixed; boundary=b",
		"expo-manifest-filters": "",
		"expo-protocol-version": "1",
		"expo-sfv-version": "0",
	});
});

test("nothing new is an empty answer", async () => {
	upstream(
		new Response(null, {
			status: 204,
			headers: { "expo-protocol-version": "1" },
		}),
	);
	const response = await ask(PHONE);
	expect(response.status).toBe(204);
	expect(response.headers.get("expo-protocol-version")).toBe("1");
});

test.each([404, 500])(
	"a refusal (%s) is never taken for an update",
	async (status) => {
		upstream(new Response("<html>", { status }));
		const response = await ask(PHONE);
		expect(response.status).toBe(502);
		expect(await response.text()).toBe("");
	},
);

test("no connection to the update service", async () => {
	vi.stubGlobal("fetch", async () => {
		throw new Error("down");
	});
	expect((await ask(PHONE)).status).toBe(502);
});

test.each([
	[{ ...PHONE, "expo-platform": "windows" }],
	[{ ...PHONE, "expo-runtime-version": "" }],
	[{ ...PHONE, "expo-runtime-version": "x".repeat(200) }],
	[{}],
])("a question no phone app asks goes nowhere: %o", async (headers) => {
	const fetched = upstream(new Response(null, { status: 204 }));
	expect((await ask(headers as Record<string, string>)).status).toBe(400);
	expect(fetched).not.toHaveBeenCalled();
});
