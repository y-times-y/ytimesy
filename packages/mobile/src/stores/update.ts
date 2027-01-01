import { AppState, Linking, Platform } from "react-native";
import { create } from "zustand";
import { APP_BUILD, BASE_URL, PUSH_TOKEN } from "@/lib/config";
import { readStored, writeStored } from "@/lib/storage";

const EVERY_MS = 60 * 60_000;
/** The newest build whose line over the message box the person closed. */
const CLOSED_KEY = "update-closed";

/** A newer Android app to download. An iPhone is updated by Apple. */
export const useUpdate = create<{
	readonly ready: boolean;
	/** Said over the message box too, until closed for this version. */
	readonly line: boolean;
}>(() => ({ ready: false, line: false }));

let newest = 0;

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
		newest = androidBuild;
		const ready = newest > APP_BUILD;
		const closed = readStored<number>(CLOSED_KEY) ?? 0;
		useUpdate.setState({ ready, line: ready && newest > closed });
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

/** Not said again over the message box until a newer one; the sidebar keeps it. */
export function closeUpdateLine() {
	writeStored(CLOSED_KEY, newest);
	useUpdate.setState({ line: false });
}

/** The browser downloads it; Android then asks to install it over this one. */
export const getUpdate = () =>
	void Linking.openURL(`${BASE_URL}/download/android`).catch(() => undefined);
