import { useEffect, useState, useSyncExternalStore } from "react";
import { hubNotice, INITIAL_HUB_LINK } from "#/domain/hub-link";
import { userHubStore } from "./user-hub-store";

/**
 * A small calm note, top right, while live updates are paused: it says what is
 * happening, offers "Retry now", never takes a click that is not its button
 * and sits clear of the composer. It is tied to the link's real state
 * (domain/hub-link.ts): it appears only after the link has been down about
 * five seconds and goes away on any sign the connection works.
 */
/**
 * Only the link's own states show here. "A new version is available" belongs
 * to the bottom-right NewVersionNotice (or the error screen's own Reload), so
 * the page never offers two Reload buttons.
 */
export function reconnectingNoticeFor(notice: ReturnType<typeof hubNotice>) {
	return notice && notice.kind !== "update" ? notice : null;
}

export function ReconnectingNotice() {
	const link = useSyncExternalStore(
		userHubStore.subscribe,
		userHubStore.link,
		() => INITIAL_HUB_LINK,
	);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const sync = () => {
			userHubStore.noteBrowser(navigator.onLine ? "online" : "offline");
			userHubStore.noteBrowser(
				document.visibilityState === "hidden" ? "hidden" : "visible",
			);
			setNow(Date.now());
		};
		sync();
		window.addEventListener("online", sync);
		window.addEventListener("offline", sync);
		document.addEventListener("visibilitychange", sync);
		return () => {
			window.removeEventListener("online", sync);
			window.removeEventListener("offline", sync);
			document.removeEventListener("visibilitychange", sync);
		};
	}, []);
	const down = (link.everOpen && !link.open) || !link.online;
	useEffect(() => {
		if (!down) return;
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [down]);
	const notice = reconnectingNoticeFor(hubNotice(link, now));
	if (!notice) return null;
	const text =
		notice.kind === "offline"
			? "You're offline. Showing the last state."
			: "Live updates are paused. Reconnecting…";
	return (
		<div
			role="status"
			data-live-status={notice.kind}
			className="pointer-events-none fixed top-12 right-4 z-[240] max-w-[min(22rem,calc(100vw-2rem))]"
		>
			<p className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5 text-muted-foreground text-xs shadow-sm">
				<span>{text}</span>
				<button
					type="button"
					className="pointer-events-auto font-medium text-foreground underline"
					onClick={() => userHubStore.retryNow()}
				>
					Retry now
				</button>
			</p>
		</div>
	);
}
