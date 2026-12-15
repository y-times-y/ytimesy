/**
 * What an agent may do to the person's other apps, decided here and nowhere
 * else (docs/computer-use-review.md): which apps are never available, which
 * need more care, what the person has allowed and for how long, and what text
 * may reach the model. Pure functions: the main process asks, a native dialog
 * answers, and tests run the same rules without a dialog.
 */
import type { TurnOrigin } from "./local-computer";

export type AppRef = { readonly name: string; readonly bundleId: string };

/** Our own app and its helper: the agent must never drive the window that holds its own approvals. */
const OWN_BUNDLES = ["com.ytimesy.desktop", "com.ytimesy.computer-tools"];

/** Never available, however the person answers. */
const BLOCKED_BUNDLE_PREFIXES = [
	"com.apple.passwords",
	"com.apple.keychainaccess",
	"com.apple.systempreferences",
	"com.apple.preferences",
	"com.1password.",
	"com.agilebits.",
	"com.bitwarden.",
	"org.keepassxc.",
	"org.keepassx.",
	"com.lastpass.",
	"com.dashlane.",
	"com.nordsec.nordpass",
	"com.enpass.",
	"com.roboform.",
	"in.sinew.enpass",
	"com.apple.securityagent",
	"com.apple.coreservices.uiagent",
];
const BLOCKED_NAME_PARTS = [
	"1password",
	"bitwarden",
	"keepass",
	"lastpass",
	"dashlane",
	"nordpass",
	"enpass",
	"roboform",
	"keychain access",
	"system settings",
	"system preferences",
	"securityagent",
];
/** "Passwords" alone is the Apple app (a name that merely contains it is not enough). */
const BLOCKED_EXACT_NAMES = ["passwords"];

/** Allowed one call at a time: they can run anything the person can. */
const SENSITIVE_BUNDLE_PREFIXES = [
	"com.apple.terminal",
	"com.googlecode.iterm2",
	"dev.warp.",
	"com.mitchellh.ghostty",
	"net.kovidgoyal.kitty",
	"org.alacritty",
	"com.github.wez.wezterm",
	"co.zeit.hyper",
	"com.apple.scripteditor",
	"com.apple.automator",
	"com.apple.activitymonitor",
	"com.apple.consolex",
	"com.apple.shortcuts",
];
const SENSITIVE_NAMES = [
	"terminal",
	"iterm",
	"warp",
	"ghostty",
	"kitty",
	"alacritty",
	"wezterm",
	"hyper",
	"script editor",
	"automator",
	"activity monitor",
	"console",
	"shortcuts",
];

export type AppTier = "blocked" | "sensitive" | "normal";

export function isOwnApp(app: AppRef): boolean {
	const id = app.bundleId.toLowerCase();
	return OWN_BUNDLES.some((own) => id === own);
}

export function appTier(app: AppRef): AppTier {
	const id = app.bundleId.toLowerCase();
	const name = app.name.trim().toLowerCase();
	if (isOwnApp(app) || name === "ytimesy" || name === "ytimesy computer tools")
		return "blocked";
	if (BLOCKED_BUNDLE_PREFIXES.some((prefix) => id.startsWith(prefix)))
		return "blocked";
	if (BLOCKED_EXACT_NAMES.includes(name)) return "blocked";
	if (BLOCKED_NAME_PARTS.some((part) => name.includes(part))) return "blocked";
	if (SENSITIVE_BUNDLE_PREFIXES.some((prefix) => id.startsWith(prefix)))
		return "sensitive";
	if (
		SENSITIVE_NAMES.some((part) => name === part || name.startsWith(`${part} `))
	)
		return "sensitive";
	return "normal";
}

/** "always": this app, in chats the person starts here, until they remove it in Settings. */
export type ApprovalChoice = "once" | "chat" | "always" | "deny";
export type Verdict = "allowed" | "ask" | "blocked";

const key = (app: AppRef) => (app.bundleId || app.name).trim().toLowerCase();

/**
 * Approvals kept in memory only: per chat for a turn the person started in the
 * window ("this app for this chat"), per turn for a turn started anywhere else
 * (a phone, the web, the Y2), so an earlier yes never carries into a turn the
 * person did not start here. Nothing is saved to disk.
 */
export function createApprovals(
	options: {
		/** Apps the person always allowed, as last saved. */
		readonly always?: readonly AppRef[];
		/** The list changed: save it. */
		readonly onAlwaysChange?: (apps: readonly AppRef[]) => void;
	} = {},
) {
	// Always allowed: only an ordinary app. A sensitive or blocked one in a saved
	// list (an old or edited file) is dropped, never trusted.
	const always = new Map<string, AppRef>();
	for (const entry of options.always ?? [])
		if (appTier(entry) === "normal")
			always.set(key(entry), { name: entry.name, bundleId: entry.bundleId });
	const alwaysList = () => [...always.values()];
	const byChat = new Map<string, Set<string>>();
	const byTurn = new Map<string, Set<string>>();
	const scope = (chatId: string, turnId: string, origin: TurnOrigin) =>
		origin === "window"
			? { map: byChat, id: chatId }
			: { map: byTurn, id: `${chatId}\u0000${turnId}` };
	return {
		verdict(
			chatId: string,
			turnId: string,
			origin: TurnOrigin,
			app: AppRef,
		): Verdict {
			const tier = appTier(app);
			if (tier === "blocked") return "blocked";
			// A sensitive app is asked about every time.
			if (tier === "sensitive") return "ask";
			// A saved yes covers only a turn started in this window, like "this chat".
			if (origin === "window" && always.has(key(app))) return "allowed";
			const { map, id } = scope(chatId, turnId, origin);
			return map.get(id)?.has(key(app)) ? "allowed" : "ask";
		},
		grant(
			chatId: string,
			turnId: string,
			origin: TurnOrigin,
			app: AppRef,
			choice: ApprovalChoice,
		) {
			if (appTier(app) !== "normal") return;
			if (choice === "always") {
				always.set(key(app), { name: app.name, bundleId: app.bundleId });
				options.onAlwaysChange?.(alwaysList());
				return;
			}
			if (choice !== "chat") return;
			const { map, id } = scope(chatId, turnId, origin);
			let apps = map.get(id);
			if (!apps) {
				apps = new Set();
				map.set(id, apps);
			}
			apps.add(key(app));
		},
		alwaysAllowed(): readonly AppRef[] {
			return alwaysList();
		},
		/** Takes an app off the always-allowed list (by bundle id, or name when it has none). */
		revokeAlways(appKey: string) {
			if (!always.delete(appKey.trim().toLowerCase())) return;
			options.onAlwaysChange?.(alwaysList());
		},
		forgetChat(chatId: string) {
			byChat.delete(chatId);
			for (const id of [...byTurn.keys()])
				if (id.startsWith(`${chatId}\u0000`)) byTurn.delete(id);
		},
		forgetTurn(chatId: string, turnId: string) {
			byTurn.delete(`${chatId}\u0000${turnId}`);
		},
	};
}

/**
 * Accessibility text on its way to the model: cut at the limit, and the value
 * of any password field removed whatever the helper sent (the helper already
 * reports such a field as filled or empty only; this is the second lock).
 */
export function redactedAppText(text: string, limit: number): string {
	const safe = text
		.split("\n")
		.map((line) =>
			line.includes("AXSecureTextField")
				? line
						.replace(/Value: "(?:[^"\\]|\\.)*"/g, "[hidden]")
						.replace(/value="(?:[^"\\]|\\.)*"/g, "[hidden]")
				: line,
		)
		.join("\n");
	return safe.length > limit ? `${safe.slice(0, limit)}\n[cut]` : safe;
}
