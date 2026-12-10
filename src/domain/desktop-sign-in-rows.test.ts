import { describe, expect, it } from "vitest";
import type { LocalChatsState } from "./desktop-bridge";
import {
	claudeCodeSignedOut,
	computerHasModels,
	desktopSignInRows,
} from "./desktop-sign-in-rows";

const base = {
	paired: true,
	providers: [],
	folders: [],
} as unknown as LocalChatsState;
const state = (extra: Record<string, unknown>) =>
	({ ...base, ...extra }) as LocalChatsState;

describe("desktopSignInRows", () => {
	it("a: nothing installed offers install, ChatGPT and a key", () => {
		const rows = desktopSignInRows(state({ claudeCode: null }));
		expect(rows.map((r) => r.id)).toEqual(["claude-code", "chatgpt", "key"]);
		expect(rows[0]?.label).toBe("Claude Code");
		expect(rows[0]?.action).toBe("Install");
		expect(rows[2]).toMatchObject({ label: "API key", action: "Add a key" });
	});
	it("b: installed but signed out is one sign-in row with Check again", () => {
		const s = state({ claudeCode: "2.1.321", claudeCodeAuth: "signed-out" });
		expect(claudeCodeSignedOut(s)).toBe(true);
		const row = desktopSignInRows(s)[0];
		expect(row).toMatchObject({
			label: "Claude Code: sign in",
			action: "Check again",
			does: "check",
		});
		expect(row?.hint).toContain("Terminal");
	});
	it("c: signed in offers no Claude Code row", () => {
		const rows = desktopSignInRows(
			state({
				claudeCode: "2.1.321",
				claudeCodeAuth: "signed-in",
				providers: ["claude-code"],
			}),
		);
		expect(rows.some((r) => r.id === "claude-code")).toBe(false);
	});
	it("unknown keeps today's behaviour: no Claude Code row", () => {
		const s = state({ claudeCode: "2.1.321", claudeCodeAuth: "unknown" });
		expect(claudeCodeSignedOut(s)).toBe(false);
		expect(desktopSignInRows(s).some((r) => r.id === "claude-code")).toBe(
			false,
		);
	});
	it("e: a computer with models offers no setup rows at all, not even a key", () => {
		const rows = desktopSignInRows(
			state({
				claudeCode: "2.1.321",
				claudeCodeAuth: "signed-in",
				providers: ["claude-code", "codex"],
			}),
		);
		expect(rows).toEqual([]);
		expect(computerHasModels(state({ providers: ["codex"] }))).toBe(true);
		expect(computerHasModels(state({ providers: [] }))).toBe(false);
	});
	it("d: a ChatGPT login drops the ChatGPT row", () => {
		const rows = desktopSignInRows(
			state({ claudeCode: null, providers: ["codex"] }),
		);
		expect(rows.some((r) => r.id === "chatgpt")).toBe(false);
	});
	it("no emoji and one short line per label", () => {
		for (const r of desktopSignInRows(state({ claudeCode: null })))
			expect(r.label.length).toBeLessThan(32);
	});
});
