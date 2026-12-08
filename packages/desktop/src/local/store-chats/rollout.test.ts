import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TURN_BOX_PATHS } from "../../../../../src/domain/turn-box-protocol.ts";
import {
	askServerFlags,
	askServerRollout,
	decideLocalOnly,
	decideRollout,
	storeOnDisk,
} from "./rollout.ts";

const base = {
	env: undefined,
	account: "user-1",
	server: null,
	onDisk: false,
	storeOpen: false,
} as const;

describe("decideRollout", () => {
	it("is off without an account", () => {
		expect(
			decideRollout({ ...base, account: null, env: "*", server: true }),
		).toEqual({ openStore: false, active: false, newChats: false });
	});

	it("is exactly the flag-off behaviour when the server says off and no store exists", () => {
		for (const storeOpen of [false, true])
			expect(decideRollout({ ...base, server: false, storeOpen })).toEqual({
				openStore: false,
				active: false,
				newChats: false,
			});
	});

	it("opens the store when the server says on, and is active only once it is open", () => {
		expect(decideRollout({ ...base, server: true })).toEqual({
			openStore: true,
			active: false,
			newChats: false,
		});
		expect(decideRollout({ ...base, server: true, storeOpen: true })).toEqual({
			openStore: true,
			active: true,
			newChats: true,
		});
	});

	it("does not start the store while the server is unknown, unless one exists already", () => {
		expect(decideRollout(base).openStore).toBe(false);
		expect(decideRollout({ ...base, onDisk: true, storeOpen: true })).toEqual({
			openStore: true,
			active: true,
			newChats: false,
		});
	});

	it("keeps reading local content but stops new local chats when the server turns the user off", () => {
		expect(
			decideRollout({ ...base, server: false, onDisk: true, storeOpen: true }),
		).toEqual({ openStore: true, active: true, newChats: false });
	});

	it("lets the development flag force it on without the server", () => {
		expect(
			decideRollout({ ...base, env: "*", server: null, storeOpen: true }),
		).toEqual({ openStore: true, active: true, newChats: true });
		expect(
			decideRollout({ ...base, env: "user-1", server: false, storeOpen: true })
				.newChats,
		).toBe(true);
		// A list that does not name this account forces nothing.
		expect(
			decideRollout({ ...base, env: "someone-else", server: false }).openStore,
		).toBe(false);
	});
});

describe("askServerRollout", () => {
	const ask = (answer: Response | Error) => {
		const calls: { url: string; init: RequestInit }[] = [];
		const run = askServerRollout({
			edgeUrl: "https://edge.example",
			identity: "ytdi1.secret.sig",
			fetch: (async (url: string, init: RequestInit) => {
				calls.push({ url, init });
				if (answer instanceof Error) throw answer;
				return answer;
			}) as never,
		});
		return { run, calls };
	};

	it("sends only the device identity, to the edge, and reads the server's answer", async () => {
		const { run, calls } = ask(Response.json({ localFirst: true }));
		expect(await run).toBe(true);
		expect(calls[0]?.url).toBe(
			`https://edge.example${TURN_BOX_PATHS.deviceLocalFirst}`,
		);
		const init = calls[0]?.init as RequestInit & {
			headers: Record<string, string>;
		};
		expect(init.headers.authorization).toBe("Bearer ytdi1.secret.sig");
		// No page-supplied claim: the body is empty.
		expect(init.body).toBe("{}");
	});

	it("is null for a refusal, a bad answer, or no network", async () => {
		expect(await ask(new Response("no", { status: 403 })).run).toBeNull();
		expect(await ask(Response.json({ localFirst: "yes" })).run).toBeNull();
		expect(await ask(new Error("offline")).run).toBeNull();
	});

	it("never logs the identity", async () => {
		const logged: unknown[] = [];
		const keep = {
			log: console.log,
			warn: console.warn,
			info: console.info,
			error: console.error,
		};
		const capture = (...args: unknown[]) => {
			logged.push(args);
		};
		console.log = console.warn = console.info = console.error = capture;
		try {
			await ask(new Error("boom")).run;
			await ask(new Response("x", { status: 500 })).run;
		} finally {
			Object.assign(console, keep);
		}
		expect(JSON.stringify(logged)).not.toContain("ytdi1");
	});
});

describe("local-only chats (YTIMESY_LOCAL_ONLY, off by default)", () => {
	const only = (input: Partial<Parameters<typeof decideLocalOnly>[0]> = {}) =>
		decideLocalOnly({
			env: undefined,
			account: "user-1",
			server: null,
			active: true,
			...input,
		});

	it("is off by default, without an account, and without an open store", () => {
		expect(only()).toBe(false);
		expect(only({ env: "*", account: null })).toBe(false);
		expect(only({ env: "*", active: false })).toBe(false);
		expect(only({ server: true, active: false })).toBe(false);
	});

	it("is on for a development list that names the account, or when the server says on", () => {
		expect(only({ env: "user-1" })).toBe(true);
		expect(only({ env: "*" })).toBe(true);
		expect(only({ env: "someone-else" })).toBe(false);
		expect(only({ server: true })).toBe(true);
		expect(only({ server: false })).toBe(false);
	});

	it("reads localOnly from the server's answer; a missing field means off", async () => {
		const ask = (body: unknown) =>
			askServerFlags({
				edgeUrl: "https://edge.example",
				identity: "ytdi1.x.y",
				fetch: (async () => Response.json(body)) as never,
			});
		expect(await ask({ localFirst: true, localOnly: true })).toEqual({
			localFirst: true,
			localOnly: true,
		});
		expect(await ask({ localFirst: true })).toEqual({
			localFirst: true,
			localOnly: false,
		});
		expect(await ask({ localFirst: false, localOnly: true })).toEqual({
			localFirst: false,
			localOnly: false,
		});
		expect(await ask({ localFirst: "yes" })).toBeNull();
	});
});

describe("storeOnDisk", () => {
	it("is true once the account's key file exists", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rollout-"));
		expect(storeOnDisk(dir)).toBe(false);
		fs.writeFileSync(path.join(dir, "keys.json"), "{}");
		expect(storeOnDisk(dir)).toBe(true);
		expect(storeOnDisk(path.join(dir, "nope"))).toBe(false);
	});
});
