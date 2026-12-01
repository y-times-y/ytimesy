import { describe, expect, it } from "vitest";
import {
	adoptCodexCliLogin,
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
				looked.push(file);
				return file.endsWith("/.codex/auth.json");
			},
		});
		expect(logins).toEqual({
			codexCli: { version: "0.161.0", login: true },
			grokCli: { version: "1.0.46", login: false },
			xaiEnvKey: false,
		});
		expect(looked).toEqual([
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
	it("takes the xAI key from the environment", () => {
		expect(adoptXaiEnvKey({ XAI_API_KEY: " xai-1 " })).toBe("xai-1");
		expect(() => adoptXaiEnvKey({})).toThrow();
	});
});
