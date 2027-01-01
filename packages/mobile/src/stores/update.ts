import { AppState, Linking, Platform } from "react-native";
import { create } from "zustand";
import { APP_BUILD, BASE_URL, PUSH_TOKEN } from "@/lib/config";

const EVERY_MS = 60 * 60_000;

/** A newer Android app to download. An iPhone is updated by Apple. */
export const useUpdate = create<{ readonly ready: boolean }>(() => ({
	ready: false,
}));

let askedAt = Number.NEGATIVE_INFINITY;

export async function checkForUpdate(now = Date.now()) {
	if (Platform.OS !== "android" || !APP_BUILD || now - askedAt < EVERY_MS)
		return;
	askedAt = now;
	try {
		const response = await fetch(`${BASE_URL}/api/version`, {
			credentials: "omit",
		});
		const { androidBuild, crash } = (await response.json()) as {
			androidBuild?: unknown;
			crash?: unknown;
		};
		// Only the journeys' build, whose made-up server asks for a real crash.
		if (PUSH_TOKEN && crash)
			setTimeout(() => {
				throw new Error("The journey's crash");
			}, 1_000);
		if (typeof androidBuild !== "number") return;
		useUpdate.setState({ ready: androidBuild > APP_BUILD });
	} catch {
		// Offline: the next time the app comes to the front asks again.
		askedAt = Number.NEGATIVE_INFINITY;
	}
}

/** At the start, and when the app comes back after an hour. */
export function watchForUpdate() {
	void checkForUpdate();
	return AppState.addEventListener("change", (state) => {
		if (state === "active") void checkForUpdate();
	});
}

/** The browser downloads it; Android then asks to install it over this one. */
export const getUpdate = () =>
	void Linking.openURL(`${BASE_URL}/download/android`).catch(() => undefined);
