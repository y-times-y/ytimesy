import * as WebBrowser from "expo-web-browser";
import { AppState } from "react-native";
import { APP_HAND_BACK } from "#/domain/desktop-sign-in";
import { APP_GITHUB_CALLBACK } from "#/domain/github-connection-callback";
import { APP_INSTALLED_LINK, installAddress } from "#/domain/github-install";
import { postJson } from "./api";
import { askedState, githubCode } from "./setup";

const FRONT_WITHIN_MS = 3_000;

/**
 * Resolves once the app is in front again. On Android a link reaches the app
 * a moment before that, and until then no other page can open.
 */
function inFront() {
	return new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(limit);
			change.remove();
			// After whoever else waits for the same moment.
			setTimeout(resolve, 0);
		};
		const change = AppState.addEventListener("change", (state) => {
			if (state === "active") done();
		});
		const limit = setTimeout(done, FRONT_WITHIN_MS);
		if (AppState.currentState === "active") done();
	});
}

/**
 * GitHub's page for choosing which repositories ytimesy may use. Comes back
 * by itself once the app is installed there.
 */
export async function installGithubApp(installationUrl: string) {
	await WebBrowser.openAuthSessionAsync(
		installAddress(installationUrl, "app"),
		APP_INSTALLED_LINK,
	);
}

/**
 * Connects GitHub in the system's browser sheet. GitHub's answer comes back
 * here, and the app finishes with its own session, so it does not matter who
 * that browser is signed in as. False when the person closed the sheet.
 */
export async function connectGithub(): Promise<boolean> {
	const { url } = await postJson<{ url: string }>("/api/github/connect", {
		handBack: APP_HAND_BACK,
	});
	const state = askedState(url);
	const result = await WebBrowser.openAuthSessionAsync(
		url,
		APP_GITHUB_CALLBACK,
	);
	if (result.type !== "success") return false;
	const { installUrl } = await postJson<{ installUrl?: string | null }>(
		"/api/github/callback",
		{ state, code: githubCode(result.url, state) },
	);
	// The account is linked; the repositories come next, without another press.
	// When that page cannot open, the sheet offers it as the one step left.
	if (installUrl) {
		await inFront();
		await installGithubApp(installUrl).catch(() => undefined);
	}
	return true;
}
