import { useServerFn } from "@tanstack/react-start";
import type { AccountCustomizations } from "#/domain/account-customizations";
import { desktopBridge } from "#/domain/desktop-bridge";
import { saveMyCustomizationsFn } from "./customizations.fn";
import { applyCustomizations } from "./customizations-host";
import { customizationsStore, useCustomizations } from "./customizations-store";

/** The web keeps mods with the account: a change there is saved to it. */
function useAccountSave() {
	const save = useServerFn(saveMyCustomizationsFn);
	return async (
		change: (bundle: AccountCustomizations) => AccountCustomizations,
	) => {
		const current = customizationsStore.get();
		if (current.source !== "account") return;
		const account = change(current.account);
		await save({ data: account });
		const next = { ...current, account };
		customizationsStore.set(next);
		applyCustomizations(next);
	};
}

/** Which mods are off, and adding or switching one: in the app's folder on the desktop, with the account on the web. */
export function useModChanges() {
	const current = useCustomizations();
	const mods = desktopBridge()?.mods;
	const saveAccount = useAccountSave();
	const off = new Set(
		current.source === "desktop"
			? (current.snapshot.off ?? [])
			: current.source === "account"
				? (current.account.off ?? [])
				: [],
	);
	const setOn = async (folder: string, on: boolean) => {
		if (mods?.setModOn) return mods.setModOn(folder, on);
		await saveAccount((bundle) => ({
			...bundle,
			off: on
				? (bundle.off ?? []).filter((name) => name !== folder)
				: [...new Set([...(bundle.off ?? []), folder])],
		}));
	};
	const add = async (
		folder: string,
		files: Readonly<Record<string, string>>,
	) => {
		if (mods?.add) return mods.add(folder, files);
		await saveAccount((bundle) => ({
			...bundle,
			mods: [
				...(bundle.mods ?? []).filter((mod) => mod.folder !== folder),
				{ folder, files },
			],
		}));
	};
	return { off, setOn, add, saveAccount };
}
