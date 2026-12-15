import { createContext, type ReactNode, useContext } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";

/**
 * The customization flag on the page (domain/customization-flag.ts): the
 * root route reads it from the server with the page and provides it here.
 * Off unless provided, so nothing customization-related shows by accident.
 */
const CustomizationFlag = createContext(false);

export function CustomizationFlagProvider(props: {
	readonly on: boolean;
	readonly children: ReactNode;
}) {
	return (
		<CustomizationFlag.Provider value={props.on}>
			{props.children}
		</CustomizationFlag.Provider>
	);
}

/** Whether "make the app your own" is on for this person. */
export function useCustomizationOn(): boolean {
	return useContext(CustomizationFlag);
}

/**
 * The desktop app's mods bridge, only while the flag is on. The app starts
 * its mods service (folder watcher, plugin processes) on the first call
 * through it, so page code reaches the bridge only through this.
 */
export function useCustomizationBridge() {
	return useCustomizationOn() ? desktopBridge()?.mods : undefined;
}
