import * as WebBrowser from "expo-web-browser";
import { APP_HAND_BACK } from "#/domain/desktop-sign-in";
import { APP_GITHUB_CALLBACK } from "#/domain/github-connection-callback";
import { postJson } from "./api";
import { askedState, githubCode } from "./setup";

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
	await postJson("/api/github/callback", {
		state,
		code: githubCode(result.url, state),
	});
	return true;
}
