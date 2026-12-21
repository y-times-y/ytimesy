import { useServerFn } from "@tanstack/react-start";
import { useEffect } from "react";
import {
	type AccountCustomizations,
	customizationsSignature,
} from "#/domain/account-customizations";
import { desktopBridge } from "#/domain/desktop-bridge";
import {
	loadMod,
	type PlacedTheme,
	placeModSlots,
} from "#/domain/mod-registry";
import type { ModsSnapshot } from "#/domain/mods-bridge";
import { sanitizeThemeCss } from "#/domain/theme-css";
import { probeMode } from "#/features/app/probe-mode";
import { authClient } from "../auth/client";
import { loadLightSchemeCss, showAppScheme } from "./app-scheme";
import { customizationOnPage } from "./customization-on";
import {
	readMyCustomizationsFn,
	saveMyCustomizationsFn,
} from "./customizations.fn";
import {
	type CustomizationsView,
	customizationsStore,
	safeModeOf,
	webSafeMode,
} from "./customizations-store";
import { themeChanged } from "./frame-theme";
import { partChoices } from "./part-choices";
import { installSelfCheck, noteShownStamp } from "./self-check-host";
import {
	showUserStyles,
	USER_STYLES_GLOBAL,
	userStylesSheet,
} from "./user-styles";

/** The signature of the bundle this browser last uploaded (the desktop app uploads only on change). */
const SYNCED_KEY = "ytimesy.customizations-synced";

function stylesOf(current: CustomizationsView) {
	if (current.source === "desktop") return current.snapshot.styles;
	if (current.source === "account") return current.account.styles;
	return [];
}

/** Theme mods that run now. */
function themesOf(current: CustomizationsView): readonly PlacedTheme[] {
	const sources =
		current.source === "desktop"
			? (current.snapshot.mods ?? [])
			: current.source === "account"
				? (current.account.mods ?? [])
				: [];
	const off =
		current.source === "desktop"
			? (current.snapshot.off ?? [])
			: current.source === "account"
				? (current.account.off ?? [])
				: [];
	const loaded = sources
		.map((source) => loadMod(source))
		.filter((mod) => mod !== null);
	return placeModSlots(loaded, {
		safeMode: false,
		off: new Set(off),
	}).themes;
}

/** A theme's CSS for the page: named, and with nothing that reaches the network (theme-css.ts). */
const themeSheet = (theme: PlacedTheme) =>
	`/* ${theme.key} */\n${sanitizeThemeCss(theme.css)}`;

/** The CSS the page shows for this state: user styles and theme mods, none in safe mode. */
export function customizationsCss(current: CustomizationsView) {
	if (safeModeOf(current).on) return "";
	return [
		userStylesSheet(stylesOf(current)),
		...themesOf(current).map(themeSheet),
	]
		.filter(Boolean)
		.join("\n");
}

/** Applies what the store holds: user styles and theme mods, unless safe mode has them off. */
export function applyCustomizations(current: CustomizationsView) {
	if (current.source === "loading") return;
	const themes = safeModeOf(current).on ? [] : themesOf(current);
	showUserStyles(customizationsCss(current));
	// The last theme that names a scheme sets it; light turns on the built-in light look.
	const scheme = customizationOnPage()
		? ([...themes].reverse().find((theme) => theme.scheme)?.scheme ?? null)
		: null;
	void showAppScheme(scheme, loadLightSchemeCss, USER_STYLES_GLOBAL)
		.catch(() => undefined)
		.finally(themeChanged);
}

/** What follows the person to the web: styles, mods and the off list; full-access plugins stay here. */
function bundleOf(snapshot: ModsSnapshot): AccountCustomizations {
	const mods = (snapshot.mods ?? []).filter((source) => {
		try {
			return (
				(JSON.parse(source.files["mod.json"] ?? "{}") as { kind?: unknown })
					.kind !== "plugin"
			);
		} catch {
			return true;
		}
	});
	return {
		styles: snapshot.styles,
		...(mods.length ? { mods } : {}),
		...(snapshot.off?.length ? { off: snapshot.off } : {}),
	};
}

/**
 * Loads the person's customizations and keeps them applied. In the desktop
 * app they come from the mods folder (hot reload: the app pushes every save)
 * and are uploaded to the account when they change, so the web and other
 * computers follow; on the web they come from the account. Renders nothing.
 */
export function CustomizationsHost() {
	const userId = authClient.useSession().data?.user.id ?? null;
	const readAccount = useServerFn(readMyCustomizationsFn);
	const saveAccount = useServerFn(saveMyCustomizationsFn);

	useEffect(() => {
		const mods = desktopBridge()?.mods;
		if (mods) {
			const show = (snapshot: ModsSnapshot) => {
				const next: CustomizationsView = { source: "desktop", snapshot };
				customizationsStore.set(next);
				applyCustomizations(next);
				noteShownStamp(snapshot.stamp);
			};
			const stop = mods.onChanged(show);
			// The Customize chat's self-check runs here, in the real page.
			const uninstall = installSelfCheck();
			void mods.read().then(show, () => undefined);
			return () => {
				stop();
				uninstall();
			};
		}
		if (!userId) return;
		let live = true;
		void readAccount().then(
			(account) => {
				if (!live) return;
				const next: CustomizationsView = {
					source: "account",
					account,
					safeMode: webSafeMode(),
				};
				partChoices.set(account.parts ?? {});
				customizationsStore.set(next);
				applyCustomizations(next);
			},
			() => undefined,
		);
		return () => {
			live = false;
		};
	}, [userId, readAccount]);

	// The desktop app's mods come from its folder; which mod draws each part
	// is the account's (picked on any device).
	useEffect(() => {
		if (!userId || !desktopBridge()?.mods || probeMode()) return;
		let live = true;
		void readAccount().then(
			(account) => {
				if (live) partChoices.set(account.parts ?? {});
			},
			() => undefined,
		);
		return () => {
			live = false;
		};
	}, [userId, readAccount]);

	// The desktop app's folder follows the person: uploaded whenever it changed.
	useEffect(() => {
		// The hidden probe window shows a pending change: it never uploads it.
		if (!userId || !desktopBridge()?.mods || probeMode()) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const upload = () => {
			const current = customizationsStore.get();
			if (current.source !== "desktop") return;
			const bundle = bundleOf(current.snapshot);
			const signature = `${userId}:${customizationsSignature(bundle)}`;
			let synced: string | null = null;
			try {
				synced = window.localStorage.getItem(SYNCED_KEY);
			} catch {
				// no storage: upload
			}
			if (synced === signature) return;
			void saveAccount({ data: bundle }).then(
				() => {
					try {
						window.localStorage.setItem(SYNCED_KEY, signature);
					} catch {
						// uploaded again next time
					}
				},
				() => undefined,
			);
		};
		upload();
		const stop = customizationsStore.subscribe(() => {
			clearTimeout(timer);
			timer = setTimeout(upload, 1000);
		});
		return () => {
			clearTimeout(timer);
			stop();
		};
	}, [userId, saveAccount]);

	return null;
}
