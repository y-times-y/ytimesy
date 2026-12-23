import { describe, expect, it } from "vitest";
import { releasedAssetReader } from "./released-assets";

const credentials = async () => ({
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: "secret",
	token: "session",
});

function reader(answer: () => Response | Promise<Response>) {
	const calls: { url: string; headers: Record<string, string> }[] = [];
	const read = releasedAssetReader({
		bucket: "bucket",
		region: "us-east-1",
		credentials,
		now: () => Date.parse("2026-12-22T17:51:30Z"),
		fetcher: (async (url: string, init: RequestInit) => {
			calls.push({ url, headers: init.headers as Record<string, string> });
			return answer();
		}) as unknown as typeof fetch,
	});
	return { read, calls };
}

describe("client files of every release, from the release bucket", () => {
	it("reads the file under the prefix the server's role may read, signed", async () => {
		const { read, calls } = reader(() => new Response("body{}"));
		const bytes = await read("styles-DOR_W2KP.css");
		expect(Buffer.from(bytes ?? []).toString()).toBe("body{}");
		expect(calls[0]?.url).toBe(
			"https://bucket.s3.us-east-1.amazonaws.com/releases/assets/styles-DOR_W2KP.css",
		);
		expect(calls[0]?.headers.authorization).toContain(
			"Credential=AKIDEXAMPLE/20261222/us-east-1/s3/aws4_request",
		);
		expect(calls[0]?.headers["x-amz-security-token"]).toBe("session");
	});

	it("is null when the bucket does not have it (S3 answers 403 without list access)", async () => {
		for (const status of [403, 404])
			expect(
				await reader(() => new Response("", { status })).read(
					"styles-NOPE1234.css",
				),
			).toBeNull();
	});

	it("asks only for a name the build makes: never a path, never the release tarballs beside it", async () => {
		const { read, calls } = reader(() => new Response("x"));
		for (const name of [
			"../603643d6c61cf8d1689795ebe1e983de.tgz",
			"..%2Fx-12345678.css",
			"a/b-12345678.css",
			"styles.css",
			"",
		])
			expect(await read(name)).toBeNull();
		expect(calls).toEqual([]);
	});
});
