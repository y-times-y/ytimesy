import { describe, expect, it } from "vitest";
import type { LocalChatsState } from "./desktop-bridge";
import {
	computerStatusLine,
	folderLabel,
	localSetupCards,
	localStartBlocker,
	middleTruncate,
} from "./local-setup-view";

const base: LocalChatsState = {
	paired: true,
	deviceId: "d",
	expiresAt: null,
	runner: "running",
	running: 0,
	providers: [],
	folders: [],
};
const none = {
	codexCli: { version: null, login: false },
	grokCli: { version: null, login: false },
	xaiEnvKey: false,
};
const card = (state: LocalChatsState, key: string) =>
	localSetupCards(state).find((c) => c.key === key);

describe("localSetupCards", () => {
	it("is Claude Code, ChatGPT, Grok, the agent CLIs, API key, in that order", () => {
		expect(localSetupCards(base).map((c) => c.key)).toEqual([
			"claude-code",
			"codex",
			"grok",
			"acp-antigravity",
			"acp-grok",
			"api-key",
		]);
	});

	it("an agent CLI: where to get it when not found, a check when found, a plain note when it is not signed in", () => {
		expect(card(base, "acp-antigravity")).toMatchObject({
			title: "Antigravity",
			done: false,
			action: "install-agent",
			installUrl: expect.stringContaining("antigravity.google"),
		});
		const found = card(
			{ ...base, acp: { "acp-antigravity": { found: true, signedIn: null } } },
			"acp-antigravity",
		);
		expect(found).toMatchObject({ done: true, action: "check" });
		expect(found?.note).toBeUndefined();
		expect(
			card(
				{ ...base, acp: { "acp-grok": { found: true, signedIn: false } } },
				"acp-grok",
			)?.note,
		).toBe("Not signed in. Run grok login in a terminal.");
	});

	it("an agent CLI that is found lets a chat start without any key", () => {
		expect(
			localStartBlocker({
				...base,
				providers: ["acp-grok"],
				folders: ["/p"],
			}),
		).toBeNull();
	});

	it("names each by what it is for, never as a second ChatGPT account", () => {
		expect(localSetupCards(base).map((c) => c.title)).toEqual([
			"Claude Code",
			"Codex",
			"Grok",
			"Antigravity",
			"Grok Build",
			"API keys",
		]);
	});

	it("Claude Code: install when missing, check again when found", () => {
		expect(card(base, "claude-code")).toMatchObject({
			done: false,
			action: "install",
		});
		expect(
			card({ ...base, claudeCode: "2.1 (Claude Code)" }, "claude-code"),
		).toMatchObject({ done: true, action: "check" });
	});

	it("ChatGPT: sign in, use the Codex CLI login, wait, or done", () => {
		expect(card(base, "codex")?.action).toBe("sign-in");
		expect(
			card(
				{
					...base,
					logins: { ...none, codexCli: { version: "1", login: true } },
				},
				"codex",
			),
		).toMatchObject({ action: "use-codex-cli" });
		expect(
			card(
				{
					...base,
					codexSignIn: {
						status: "pending",
						userCode: "A",
						verificationUrl: "https://x",
					},
				} as LocalChatsState,
				"codex",
			)?.action,
		).toBe("waiting");
		expect(card({ ...base, providers: ["codex"] }, "codex")).toMatchObject({
			done: true,
			action: "sign-out",
		});
	});

	it("Grok: add key, use an environment key, use the CLI sign-in, or say it has none", () => {
		expect(card(base, "grok")?.action).toBe("add-key");
		expect(
			card({ ...base, logins: { ...none, xaiEnvKey: true } }, "grok")?.action,
		).toBe("use-env-key");
		const cli = card(
			{ ...base, logins: { ...none, grokCli: { version: "1", login: true } } },
			"grok",
		);
		expect(cli).toMatchObject({ action: "use-grok-cli", use: "grok-cli" });
		expect(cli?.note).toBeUndefined();
		const unusable = card(
			{
				...base,
				logins: {
					...none,
					grokCli: { version: "1", login: false, unusable: true },
				},
			},
			"grok",
		);
		expect(unusable?.action).toBe("add-key");
		expect(unusable?.note).toMatch(/grok login/);
		// A CLI with no login file says nothing; a key already saved ends the offer.
		expect(
			card(
				{
					...base,
					logins: { ...none, grokCli: { version: "1", login: false } },
				},
				"grok",
			)?.note,
		).toBeUndefined();
		expect(
			card(
				{
					...base,
					providers: ["xai"],
					logins: { ...none, grokCli: { version: "1", login: true } },
				},
				"grok",
			),
		).toMatchObject({ done: true, action: "add-key", use: undefined });
		expect(card({ ...base, providers: ["xai"] }, "grok")?.done).toBe(true);
	});

	it("API key card is done when any of the four has a key", () => {
		expect(card(base, "api-key")?.done).toBe(false);
		expect(card({ ...base, providers: ["google"] }, "api-key")?.done).toBe(
			true,
		);
		expect(card({ ...base, providers: ["xai"] }, "api-key")?.done).toBe(false);
	});
});

describe("localStartBlocker", () => {
	const ready: LocalChatsState = {
		...base,
		providers: ["codex"],
		folders: ["/a"],
	};
	it("names the one missing thing, in order", () => {
		expect(localStartBlocker({ ...base, paired: false })).toBe(
			"Turn on this computer first.",
		);
		expect(localStartBlocker({ ...base, folders: ["/a"] })).toBe(
			"Connect a model first.",
		);
		expect(localStartBlocker({ ...base, providers: ["codex"] })).toBe(
			"Add a project folder first.",
		);
		expect(localStartBlocker(ready)).toBeNull();
	});
	it("Claude Code alone counts as a model", () => {
		expect(
			localStartBlocker({
				...base,
				claudeCode: "2 (Claude Code)",
				folders: ["/a"],
			}),
		).toBeNull();
	});
});

describe("computerStatusLine", () => {
	it("reads Ready, Running n chats, Paused", () => {
		expect(computerStatusLine(base)).toBe("Ready");
		expect(computerStatusLine({ ...base, running: 1 })).toBe("Running 1 chat");
		expect(computerStatusLine({ ...base, running: 2 })).toBe("Running 2 chats");
		expect(computerStatusLine({ ...base, runner: "refused" })).toBe("Paused");
	});
});

describe("folder labels", () => {
	it("puts the folder name first and shortens a long path in the middle", () => {
		expect(folderLabel("/Users/me/code/site")).toBe("site");
		expect(folderLabel("C:\\Users\\me\\site\\")).toBe("site");
		expect(middleTruncate("/short", 40)).toBe("/short");
		const long =
			"/Users/het/Documents/Projects/client-work/2026/very-long-folder-name";
		const cut = middleTruncate(long, 30);
		expect(cut.length).toBe(30);
		expect(cut).toContain("…");
		expect(cut.startsWith("/Users")).toBe(true);
		expect(cut.endsWith("folder-name")).toBe(true);
	});
});
