import { describe, expect, it, vi } from "vitest";
import { conditionalFetch } from "./conditional-fetch";

const get = (url: string, token = "token a") =>
	new Request(url, { headers: { authorization: token } });

function github() {
	let body = JSON.stringify([{ n: 1 }]);
	let etag = '"v1"';
	const seen: (string | null)[] = [];
	const transport = vi.fn(async (input: RequestInfo | URL) => {
		const request = input as Request;
		seen.push(request.headers.get("if-none-match"));
		if (request.headers.get("if-none-match") === etag)
			return new Response(null, { status: 304 });
		return new Response(body, {
			status: 200,
			headers: { etag, "content-type": "application/json", link: "<x>" },
		});
	}) as unknown as typeof fetch;
	return {
		transport,
		seen,
		change(next: unknown) {
			body = JSON.stringify(next);
			etag = '"v2"';
		},
	};
}

describe("conditional GitHub reads", () => {
	it("keeps the request URL on every answer (Octokit's pagination builds the next page from response.url)", async () => {
		const upstream = github();
		const fetcher = conditionalFetch(upstream.transport);
		const url = "https://api.github.com/a?page=1";
		const first = await fetcher(get(url));
		expect(first.url).toBe(url);
		const replayed = await fetcher(get(url));
		expect(replayed.url).toBe(url);
	});
	it("revalidates with the ETag and turns a 304 into the kept 200", async () => {
		const upstream = github();
		const fetcher = conditionalFetch(upstream.transport);
		const first = await fetcher(get("https://api.github.com/a"));
		expect(await first.json()).toEqual([{ n: 1 }]);
		const second = await fetcher(get("https://api.github.com/a"));
		expect(second.status).toBe(200);
		expect(second.headers.get("link")).toBe("<x>");
		expect(await second.json()).toEqual([{ n: 1 }]);
		expect(upstream.seen).toEqual([null, '"v1"']);
		expect(fetcher.stats.notModified).toBe(1);
	});

	it("returns a changed answer fresh", async () => {
		const upstream = github();
		const fetcher = conditionalFetch(upstream.transport);
		await fetcher(get("https://api.github.com/a"));
		upstream.change([{ n: 2 }]);
		expect(
			await (await fetcher(get("https://api.github.com/a"))).json(),
		).toEqual([{ n: 2 }]);
	});

	it("never serves one token's answer to another", async () => {
		const upstream = github();
		const fetcher = conditionalFetch(upstream.transport);
		await fetcher(get("https://api.github.com/a", "token a"));
		await fetcher(get("https://api.github.com/a", "token b"));
		expect(upstream.seen).toEqual([null, null]);
	});

	it("passes writes through untouched", async () => {
		const upstream = github();
		const fetcher = conditionalFetch(upstream.transport);
		await fetcher(
			new Request("https://api.github.com/a", {
				method: "POST",
				body: "{}",
				headers: { authorization: "token a" },
			}),
		);
		expect(upstream.seen).toEqual([null]);
		expect(fetcher.stats.stored).toBe(0);
	});
});
