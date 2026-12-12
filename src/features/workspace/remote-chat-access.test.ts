import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
	canEditLocalFiles,
	localChangesQuery,
	localExplorerQuery,
	localSourceQuery,
	saveLocalFile,
} from "./local-chat-files";
import {
	callComputer,
	RemoteRefused,
	remoteChatFiles,
} from "./remote-chat-access";

const CHAT = "22222222-2222-4222-8222-222222222222";
const DEVICE = "11111111-1111-4111-8111-111111111111";

type Sent = { url: string; body: Record<string, unknown> };

/** A fake server: each call answers with the lines `answer` gives for its request. */
function server(
	answer: (request: { call: { m: string } }) => unknown[] | Response,
) {
	const sent: Sent[] = [];
	const fetcher = (async (url: string, init: RequestInit) => {
		const body = JSON.parse(String(init.body)) as Record<string, unknown>;
		sent.push({ url, body });
		const out = answer(body.request as { call: { m: string } });
		if (out instanceof Response) return out;
		return new Response(
			out.map((line) => `${JSON.stringify(line)}\n`).join(""),
			{ headers: { "content-type": "application/x-ndjson" } },
		);
	}) as typeof fetch;
	return { sent, fetcher };
}

describe("a call to the app on a computer", () => {
	it("posts the typed request for the chat (and the computer the page knows) and answers the result", async () => {
		const s = server(() => [
			{ t: "result", data: { paths: ["a.ts"] } },
			{ t: "end" },
		]);
		const data = await callComputer(
			{ chatId: CHAT, deviceId: DEVICE },
			{ m: "files.list" },
			s.fetcher,
		);
		expect(data).toEqual({ paths: ["a.ts"] });
		expect(s.sent).toEqual([
			{
				url: "/api/local-live/channel",
				body: {
					chatId: CHAT,
					deviceId: DEVICE,
					request: { v: 1, call: { m: "files.list" } },
				},
			},
		]);
	});

	it("an app from before the channel answers bad-request: the page says to update it", async () => {
		const s = server(() => [{ t: "error", code: "bad-request" }]);
		const error = await callComputer(
			{ chatId: CHAT },
			{ m: "files.list" },
			s.fetcher,
		).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(RemoteRefused);
		expect((error as RemoteRefused).code).toBe("old-app");
		expect((error as Error).message).toBe(
			"Update ytimesy on your computer to use this here.",
		);
	});

	it("a scope the browser lacks reads as the one line to grant it on the computer", async () => {
		const s = server(() => [{ t: "error", code: "scope-edit" }]);
		await expect(
			callComputer(
				{ chatId: CHAT },
				{ m: "files.write", path: "a", text: "", base: { overwrite: true } },
				s.fetcher,
			),
		).rejects.toThrow("Allow Edit files for this browser on your computer.");
	});

	it("a refusal before the stream reads as the server's code", async () => {
		const s = server(() =>
			Response.json({ error: "computer-off" }, { status: 404 }),
		);
		await expect(
			callComputer({ chatId: CHAT }, { m: "files.list" }, s.fetcher),
		).rejects.toThrow("Your computer is off.");
	});
});

describe("the Files tab over the channel", () => {
	it("lists, reads, saves and reads changes through the app on the computer", async () => {
		const s = server((request) => {
			switch (request.call.m) {
				case "files.list":
					return [
						{
							t: "result",
							data: { paths: ["a.ts", "b.md"], truncated: false },
						},
						{ t: "end" },
					];
				case "files.read":
					return [
						{
							t: "result",
							data: { text: "let a", truncated: false, version: "v1" },
						},
						{ t: "end" },
					];
				case "files.write":
					return [
						{ t: "result", data: { saved: true, version: "v2" } },
						{ t: "end" },
					];
				default:
					return [
						{
							t: "result",
							data: [
								{ path: "a.ts", kind: "update", additions: 1, deletions: 0 },
							],
						},
						{ t: "end" },
					];
			}
		});
		const local = remoteChatFiles(
			{ chatId: CHAT, deviceId: DEVICE },
			s.fetcher,
		);
		const client = new QueryClient();
		expect(await client.fetchQuery(localExplorerQuery(local))).toEqual({
			root: null,
			paths: ["a.ts", "b.md"],
		});
		expect(await client.fetchQuery(localSourceQuery(local, "a.ts"))).toEqual({
			path: "a.ts",
			text: "let a",
			version: "v1",
		});
		expect(canEditLocalFiles(local)).toBe(true);
		expect(
			await saveLocalFile(local, "a.ts", "let b", { version: "v1" }),
		).toEqual({ saved: true, version: "v2" });
		expect(await client.fetchQuery(localChangesQuery(local))).toEqual([
			{ path: "a.ts", kind: "update", additions: 1, deletions: 0 },
		]);
		expect(
			s.sent.map(
				(sent) => (sent.body.request as { call: { m: string } }).call.m,
			),
		).toEqual(["files.list", "files.read", "files.write", "diff"]);
		// Two chats' (or two computers') listings never share a cache entry.
		expect(localExplorerQuery(local).queryKey).not.toEqual(
			localExplorerQuery(remoteChatFiles({ chatId: CHAT }, s.fetcher)).queryKey,
		);
	});
});
