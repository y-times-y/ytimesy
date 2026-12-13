import { useServerFn } from "@tanstack/react-start";
import { useEffect } from "react";
import {
	type AccountCustomizations,
	customizationsSignature,
} from "#/domain/account-customizations";
import { desktopBridge } from "#/domain/desktop-bridge";
import type { ModsSnapshot } from "#/domain/mods-bridge";
import { authClient } from "../auth/client";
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
import { showUserStyles, userStylesSheet } from "./user-styles";

/** The signature of the bundle this browser last uploaded (the desktop app uploads only on change). */
const SYNCED_KEY = "ytimesy.customizations-synced";

function stylesOf(current: CustomizationsView) {
	if (current.source === "desktop") return current.snapshot.styles;
	if (current.source === "account") return current.account.styles;
	return [];
}

/** Applies what the store holds: the styles, unless safe mode has them off. */
export function applyCustomizations(current: CustomizationsView) {
	if (current.source === "loading") return;
	showUserStyles(
		safeModeOf(current).on ? "" : userStylesSheet(stylesOf(current)),
	);
}

function bundleOf(snapshot: ModsSnapshot): AccountCustomizations {
	return { styles: snapshot.styles };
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
			};
			const stop = mods.onChanged(show);
			void mods.read().then(show, () => undefined);
			return stop;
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
				customizationsStore.set(next);
				applyCustomizations(next);
			},
			() => undefined,
		);
		return () => {
			live = false;
		};
	}, [userId, readAccount]);

	// The desktop app's folder follows the person: uploaded whenever it changed.
	useEffect(() => {
		if (!userId || !desktopBridge()?.mods) return;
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
