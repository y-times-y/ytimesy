/** The phone app's project at Expo (packages/mobile/app.json). */
const SERVICE = "https://u.expo.dev/5d9c2fa2-5867-44dd-8580-69b374163033";
const TIMEOUT_MS = 8_000;
const ASKED = [
	"accept",
	"eas-client-id",
	"expo-platform",
	"expo-protocol-version",
	"expo-runtime-version",
];
const MOST_LETTERS = 100;

/**
 * "Is there a small update for this phone app?", passed on to the service that
 * keeps them. The app is built with our address, so the service can change
 * without a new app. A failure is said as one: the app then runs what it has.
 */
export async function phoneAppUpdate(request: Request): Promise<Response> {
	const platform = request.headers.get("expo-platform") ?? "";
	const runtime = request.headers.get("expo-runtime-version") ?? "";
	if (
		!["android", "ios"].includes(platform) ||
		!runtime ||
		runtime.length > MOST_LETTERS
	)
		return new Response(null, { status: 400 });
	const headers = new Headers({ "expo-channel-name": "production" });
	for (const name of ASKED) {
		const value = request.headers.get(name);
		if (value) headers.set(name, value);
	}
	const found = await fetch(SERVICE, {
		headers,
		signal: AbortSignal.timeout(TIMEOUT_MS),
	}).catch(() => null);
	if (!found?.ok) return new Response(null, { status: 502 });
	const answered = new Headers({ "Cache-Control": "private, no-store" });
	for (const [name, value] of found.headers)
		if (name === "content-type" || name.startsWith("expo-"))
			answered.set(name, value);
	return new Response(found.status === 204 ? null : found.body, {
		status: found.status,
		headers: answered,
	});
}
