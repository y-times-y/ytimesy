import { describe, expect, it, vi } from "vitest";
import { XaiLoginExpired } from "../../../../src/server/jobs/device-xai.ts";
import {
	adoptCodexCliLogin,
	adoptGrokCliLogin,
	adoptXaiEnvKey,
	detectedProviders,
	detectLogins,
} from "./logins.ts";

const found = (versions: Record<string, string>) =>
	((
		bin: string,
		_args: unknown,
		_opts: unknown,
		done: (...a: unknown[]) => void,
	) => {
		const key = Object.keys(versions).find((name) => bin.endsWith(name));
		if (key) done(null, `${versions[key]}\n`);
		else done(new Error("ENOENT"), "");
	}) as never;

describe("detectLogins", () => {
	it("reports versions and login-file presence without reading the files", async () => {
		const looked: string[] = [];
		const logins = await detectLogins({
			env: {},
			home: "/home/u",
			run: found({ codex: "codex-cli 0.161.0", grok: "grok 1.0.46 (abc)" }),
			exists: (file) => {
				const name = file.replaceAll("\\", "/");
				looked.push(name);
				return name.endsWith("/.codex/auth.json");
			},
		});
		expect(logins).toEqual({
			codexCli: { version: "0.161.0", login: true },
			grokCli: { version: "1.0.46", login: false },
			xaiEnvKey: false,
		});
		expect(looked.sort()).toEqual([
			"/home/u/.codex/auth.json",
			"/home/u/.grok/auth.json",
		]);
	});

	it("notices a login file without the CLI and a key in the environment", async () => {
		const logins = await detectLogins({
			env: { XAI_API_KEY: "xai-secret" },
			home: "/h",
			run: found({}),
			exists: (file) => file.includes(".codex"),
		});
		expect(logins.codexCli).toEqual({ version: null, login: true });
		expect(logins.grokCli).toEqual({ version: null, login: false });
		expect(logins.xaiEnvKey).toBe(true);
		expect(JSON.stringify(logins)).not.toContain("xai-secret");
	});
});

describe("detecting the Grok CLI login", () => {
	const cli = {
		"https://auth.x.ai::c": {
			key: "tok",
			refresh_token: "ref",
			expires_at: "2026-10-02T11:44:01Z",
			oidc_issuer: "https://auth.x.ai/oauth2",
		},
	};
	const detect = (text: string | null) =>
		detectLogins({
			env: {},
			home: "/h",
			run: found({ grok: "grok 1.0.46" }),
			exists: (file) => file.includes(".grok") && text !== null,
			readGrokLogin: () => text,
		});
	it("a usable login is found, and no token is in the result", async () => {
		const logins = await detect(JSON.stringify(cli));
		expect(logins.grokCli).toEqual({ version: "1.0.46", login: true });
		expect(JSON.stringify(logins)).not.toMatch(/tok|ref/);
	});
	it("a login file with nothing to reuse is unusable", async () => {
		expect((await detect("{}")).grokCli).toMatchObject({
			login: false,
			unusable: true,
		});
		expect((await detect("not json")).grokCli).toMatchObject({
			unusable: true,
		});
	});
	it("no login file is neither", async () => {
		expect((await detect(null)).grokCli).toEqual({
			version: "1.0.46",
			login: false,
		});
	});
});

describe("detectedProviders", () => {
	const none = {
		codexCli: { version: null, login: false },
		grokCli: { version: null, login: false },
		xaiEnvKey: false,
	};
	it("lists providers that are found and not yet in use", () => {
		const logins = {
			...none,
			codexCli: { version: "0.1.0", login: true },
			xaiEnvKey: true,
		};
		expect(detectedProviders(logins, [])).toEqual(["codex", "xai"]);
		expect(detectedProviders(logins, ["codex"])).toEqual(["xai"]);
	});
	it("a CLI without a login is not a provider to use", () => {
		expect(
			detectedProviders(
				{ ...none, codexCli: { version: "0.1.0", login: false } },
				[],
			),
		).toEqual([]);
	});
});

describe("adopting a login", () => {
	const login = {
		auth_mode: "chatgpt",
		tokens: {
			id_token: "i",
			access_token: "a",
			refresh_token: "r",
			account_id: "acc",
		},
	};
	it("takes the Codex CLI's login only when it is a ChatGPT login", () => {
		expect(adoptCodexCliLogin("/h", () => JSON.stringify(login))).toEqual(
			login,
		);
		expect(() =>
			adoptCodexCliLogin("/h", () =>
				JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk" }),
			),
		).toThrow(/ChatGPT/);
		expect(() =>
			adoptCodexCliLogin("/h", () => {
				throw new Error("ENOENT");
			}),
		).toThrow(/Codex/);
	});
	const cliFile = (expires: string) =>
		JSON.stringify({
			"https://auth.x.ai::c": {
				key: "access-old",
				refresh_token: "refresh-old",
				expires_at: expires,
				oidc_issuer: "https://auth.x.ai/oauth2",
			},
		});
	const now = Date.parse("2026-12-05T00:00:00Z");
	it("takes a still-fresh Grok login without calling xAI", async () => {
		const refresh = vi.fn();
		const json = await adoptGrokCliLogin("/h", {
			readFile: () => cliFile("2026-12-05T01:00:00Z"),
			refresh,
			now,
		});
		expect(refresh).not.toHaveBeenCalled();
		expect(JSON.parse(json)).toMatchObject({
			accessToken: "access-old",
			refreshToken: "refresh-old",
		});
	});
	it("renews an expired Grok login and keeps the new tokens", async () => {
		const json = await adoptGrokCliLogin("/h", {
			readFile: () => cliFile("2026-10-02T11:44:01Z"),
			refresh: async (token) => {
				expect(token).toBe("refresh-old");
				return {
					access_token: "new",
					refresh_token: "newer",
					expires_in: 3600,
				};
			},
			now,
		});
		expect(JSON.parse(json)).toEqual({
			accessToken: "new",
			refreshToken: "newer",
			expiresAt: now + 3_600_000,
		});
	});
	it("says so when xAI no longer accepts the Grok login", async () => {
		await expect(
			adoptGrokCliLogin("/h", {
				readFile: () => cliFile("2026-10-02T11:44:01Z"),
				refresh: async () => {
					throw new XaiLoginExpired();
				},
				now,
			}),
		).rejects.toThrow(/grok login/);
	});
	it("refuses a Grok file with no sign-in to reuse", async () => {
		await expect(
			adoptGrokCliLogin("/h", { readFile: () => "{}" }),
		).rejects.toThrow(/no sign-in/);
		await expect(
			adoptGrokCliLogin("/h", {
				readFile: () => {
					throw new Error("ENOENT");
				},
			}),
		).rejects.toThrow(/Could not read/);
	});
	it("takes the xAI key from the environment", () => {
		expect(adoptXaiEnvKey({ XAI_API_KEY: " xai-1 " })).toBe("xai-1");
		expect(() => adoptXaiEnvKey({})).toThrow();
	});
});
