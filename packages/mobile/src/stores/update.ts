import * as Updates from "expo-updates";
import { AppState, Linking, Platform } from "react-native";
import { create } from "zustand";
import { BASE_URL, PUSH_TOKEN } from "@/lib/config";
import { APP_BUILD } from "@/lib/installed";
import { finishWriting, readStored, writeStored } from "@/lib/storage";

const EVERY_MS = 60 * 60_000;
/** The version whose line over the message box the person closed. */
const CLOSED_KEY = "update-closed";
/** The small update that was to run from the next start. */
const NEXT_KEY = "update-next";

/**
 * Two kinds of update. A small one is downloaded by itself and runs from the
 * next start: "restart". A new Android app is the person's to download:
 * "install"; an iPhone gets that from Apple.
 */
export const useUpdate = create<{
	readonly ready: "restart" | "install" | null;
	/** Said over the message box too, until closed for this version. */
	readonly line: boolean;
}>(() => ({ ready: null, line: false }));

let newestBuild = 0;
let downloaded: string | null = null;

const next = readStored<string>(NEXT_KEY);
/** It was to run and something else does: it broke, and the updater went back. */
const broken = next === Updates.updateId ? null : next;

const version = () => downloaded ?? String(newestBuild);

function offer() {
	const ready = downloaded
		? "restart"
		: newestBuild > APP_BUILD
			? "install"
			: null;
	useUpdate.setState({
		ready,
		line: ready !== null && readStored(CLOSED_KEY) !== version(),
	});
}

/** The updater has it on the phone, from its own check at the start or ours. */
export function updateDownloaded(id: string) {
	// The server still has it, so it is downloaded again at every start.
	if (id === broken) return;
	writeStored(NEXT_KEY, id);
	downloaded = id;
	offer();
}

let askedAt = Number.NEGATIVE_INFINITY;

/** The updater looks by itself at each start; this is for an app left open. */
async function fetchSmallUpdate() {
	if (!Updates.isEnabled) return;
	try {
		const { isAvailable } = await Updates.checkForUpdateAsync();
		if (isAvailable) await Updates.fetchUpdateAsync();
	} catch {
		// Offline, or a server that cannot say: the next start asks again.
	}
}

async function askForNewApp() {
	if (Platform.OS !== "android" || !APP_BUILD) return;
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
		newestBuild = androidBuild;
		offer();
	} catch {
		// Offline: the next time the app comes to the front asks again.
		askedAt = Number.NEGATIVE_INFINITY;
	}
}

export async function checkForUpdate(now = Date.now()) {
	if (now - askedAt < EVERY_MS) return;
	askedAt = now;
	await Promise.all([askForNewApp(), fetchSmallUpdate()]);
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
	writeStored(CLOSED_KEY, version());
	useUpdate.setState({ line: false });
}

/** A new app: the browser downloads it, and Android asks to install it over this one. */
export function getUpdate() {
	if (useUpdate.getState().ready === "restart")
		void finishWriting()
			.then(() => Updates.reloadAsync())
			.catch(() => undefined);
	else
		void Linking.openURL(`${BASE_URL}/download/android`).catch(() => undefined);
}
