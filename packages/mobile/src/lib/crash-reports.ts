import { Platform } from "react-native";
import { APP_VERSION, BASE_URL } from "./config";
import { APP_RUNS } from "./installed";
import { readStored, removeStored, writeStoredNow } from "./storage";

const LAST_KEY = "last-crash";
/** One broken screen can fail many times a second. */
const MOST = 5;

type Kind = "phone-fatal" | "phone-error" | "phone-screen";

/** An error's words may quote what was typed or answered: long quotes go. */
export const withoutQuotes = (text: string) =>
	text.replace(/(["'`])(?:(?!\1)[\s\S]){24,}\1/g, "$1...$1");

function reportOf(error: unknown, kind: Kind) {
	const known = error instanceof Error ? error : new Error(String(error));
	const message = withoutQuotes(known.message);
	return {
		kind,
		message: message.slice(0, 300),
		// The stack opens with the message, quotes and all.
		stack: (known.stack ?? "").replace(known.message, message).slice(0, 3_000),
		build: `${APP_VERSION} (${APP_RUNS})`,
		platform: `${Platform.OS} ${Platform.Version}`,
	};
}

/** Without the session: who it happened to is not asked. */
const send = (report: unknown) =>
	fetch(`${BASE_URL}/api/client-error`, {
		method: "POST",
		credentials: "omit",
		headers: { "Content-Type": "application/json", Origin: BASE_URL },
		body: JSON.stringify(report),
	});

let sent = 0;

export function reportError(error: unknown, kind: Kind) {
	if (__DEV__ || sent >= MOST) return;
	sent += 1;
	void send(reportOf(error, kind)).catch(() => undefined);
}

/** An error that closes the app is kept first and sent at the next start. */
export function watchCrashes() {
	if (__DEV__) return;
	const last = readStored<unknown>(LAST_KEY);
	if (last)
		void send(last)
			.then(({ ok }) => ok && removeStored(LAST_KEY))
			.catch(() => undefined);
	const before = ErrorUtils.getGlobalHandler();
	ErrorUtils.setGlobalHandler((error, fatal) => {
		if (fatal) writeStoredNow(LAST_KEY, reportOf(error, "phone-fatal"));
		else reportError(error, "phone-error");
		before(error, fatal);
	});
}
