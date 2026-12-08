import { describe, expect, it } from "vitest";
import {
	appTier,
	createApprovals,
	isOwnApp,
	redactedAppText,
} from "./computer-policy";

const app = (name: string, bundleId: string) => ({ name, bundleId });

describe("appTier", () => {
	it("blocks password managers, Keychain Access, the Passwords app and System Settings", () => {
		for (const blocked of [
			app("Passwords", "com.apple.Passwords"),
			app("Keychain Access", "com.apple.keychainaccess"),
			app("1Password", "com.1password.1password"),
			app("1Password 7", "com.agilebits.onepassword7"),
			app("Bitwarden", "com.bitwarden.desktop"),
			app("KeePassXC", "org.keepassxc.keepassxc"),
			app("LastPass", "com.lastpass.LastPass"),
			app("Dashlane", "com.dashlane.dashlanephonefinal"),
			app("System Settings", "com.apple.systempreferences"),
		])
			expect(appTier(blocked), blocked.name).toBe("blocked");
	});
	it("blocks by name when the bundle id is unknown", () => {
		expect(appTier(app("Some 1Password helper", ""))).toBe("blocked");
		expect(appTier(app("keychain access", ""))).toBe("blocked");
	});
	it("blocks ytimesy itself and its helper", () => {
		expect(appTier(app("ytimesy", "com.ytimesy.desktop"))).toBe("blocked");
		expect(
			appTier(app("ytimesy Computer Tools", "com.ytimesy.computer-tools")),
		).toBe("blocked");
		expect(isOwnApp(app("ytimesy", "com.ytimesy.desktop"))).toBe(true);
	});
	it("treats terminals and automation tools as sensitive", () => {
		for (const sensitive of [
			app("Terminal", "com.apple.Terminal"),
			app("iTerm2", "com.googlecode.iterm2"),
			app("Warp", "dev.warp.Warp-Stable"),
			app("Ghostty", "com.mitchellh.ghostty"),
			app("Script Editor", "com.apple.ScriptEditor2"),
			app("Automator", "com.apple.Automator"),
			app("Activity Monitor", "com.apple.ActivityMonitor"),
		])
			expect(appTier(sensitive), sensitive.name).toBe("sensitive");
	});
	it("lets an ordinary app through", () => {
		expect(appTier(app("Notes", "com.apple.Notes"))).toBe("normal");
		expect(appTier(app("Safari", "com.apple.Safari"))).toBe("normal");
	});
});

describe("approvals", () => {
	it("asks the first time, then remembers 'this app for this chat'", () => {
		const approvals = createApprovals();
		const notes = app("Notes", "com.apple.Notes");
		expect(approvals.verdict("c1", "t1", "window", notes)).toBe("ask");
		approvals.grant("c1", "t1", "window", notes, "chat");
		expect(approvals.verdict("c1", "t1", "window", notes)).toBe("allowed");
		// A later turn of the same chat, from the window: still allowed.
		expect(approvals.verdict("c1", "t2", "window", notes)).toBe("allowed");
		// Another chat is not.
		expect(approvals.verdict("c2", "t9", "window", notes)).toBe("ask");
		// Another app is not.
		expect(
			approvals.verdict("c1", "t1", "window", app("Mail", "com.apple.mail")),
		).toBe("ask");
	});
	it("'allow once' is not remembered", () => {
		const approvals = createApprovals();
		const notes = app("Notes", "com.apple.Notes");
		approvals.grant("c1", "t1", "window", notes, "once");
		expect(approvals.verdict("c1", "t1", "window", notes)).toBe("ask");
	});
	it("'deny' is not remembered either, so the person can say yes next time", () => {
		const approvals = createApprovals();
		const notes = app("Notes", "com.apple.Notes");
		approvals.grant("c1", "t1", "window", notes, "deny");
		expect(approvals.verdict("c1", "t1", "window", notes)).toBe("ask");
	});
	it("never allows a blocked app, whatever was granted", () => {
		const approvals = createApprovals();
		const keychain = app("Keychain Access", "com.apple.keychainaccess");
		approvals.grant("c1", "t1", "window", keychain, "chat");
		expect(approvals.verdict("c1", "t1", "window", keychain)).toBe("blocked");
	});
	it("remembers a sensitive app for one call only, even when 'this chat' was chosen", () => {
		const approvals = createApprovals();
		const terminal = app("Terminal", "com.apple.Terminal");
		approvals.grant("c1", "t1", "window", terminal, "chat");
		expect(approvals.verdict("c1", "t1", "window", terminal)).toBe("ask");
	});
	it("a turn started remotely or in the Y2 keeps its approvals to that turn", () => {
		const approvals = createApprovals();
		const notes = app("Notes", "com.apple.Notes");
		// Allowed earlier from the window for this chat: does not carry to a remote turn.
		approvals.grant("c1", "t0", "window", notes, "chat");
		expect(approvals.verdict("c1", "t1", "remote", notes)).toBe("ask");
		approvals.grant("c1", "t1", "remote", notes, "chat");
		expect(approvals.verdict("c1", "t1", "remote", notes)).toBe("allowed");
		// The next remote turn asks again.
		expect(approvals.verdict("c1", "t2", "remote", notes)).toBe("ask");
		expect(approvals.verdict("c1", "t3", "y2", notes)).toBe("ask");
	});
	it("forgets a chat's approvals when it is gone", () => {
		const approvals = createApprovals();
		const notes = app("Notes", "com.apple.Notes");
		approvals.grant("c1", "t1", "window", notes, "chat");
		approvals.forgetChat("c1");
		expect(approvals.verdict("c1", "t1", "window", notes)).toBe("ask");
	});
});

describe("redactedAppText", () => {
	it("keeps ordinary text and cuts it at the limit", () => {
		expect(redactedAppText("hello", 100)).toBe("hello");
		expect(redactedAppText("a".repeat(50), 10)).toBe(
			`${"a".repeat(10)}\n[cut]`,
		);
	});
	it("never lets the value of a secure field through, whatever the helper sent", () => {
		const text = [
			'1 AXTextField "Email" Value: "ada@example.com"',
			'2 AXSecureTextField "Password" Value: "hunter2" (filled)',
			'3 AXTextField Value: "hunter2" Subrole: AXSecureTextField',
		].join("\n");
		const out = redactedAppText(text, 1000);
		expect(out).toContain("ada@example.com");
		expect(out).not.toContain("hunter2");
		expect(out).toContain("[hidden]");
	});
});
