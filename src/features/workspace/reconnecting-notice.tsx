import {
	lazy,
	Suspense,
	useEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { hubNotice, INITIAL_HUB_LINK } from "#/domain/hub-link";
import { userHubStore } from "./user-hub-store";

// The desktop app's update prompt (desktop-update-notice.tsx): lazy, so the web never loads it.
const DesktopUpdateNotice = lazy(() => import("./desktop-update-notice"));

/**
 * A small calm note, top right, while live updates are paused: it says what is
 * happening, offers "Retry now", never takes a click that is not its button
 * and sits clear of the composer. It is tied to the link's real state
 * (domain/hub-link.ts): it appears only after the link has been down about
 * five seconds and goes away on any sign the connection works.
 */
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
	const notice = hubNotice(link, now);
	// After mount only (the server and the first client render show nothing here).
	const [desktopUpdates, setDesktopUpdates] = useState(false);
	useEffect(() => {
		setDesktopUpdates(Boolean(window.ytimesyDesktop?.updates));
	}, []);
	// The web build differs from the Worker: in the desktop app the page always
	// comes from the server and the app shell updates only through its updater,
	// so the web Reload never shows there and nothing else takes its place.
	const inDesktop =
		notice?.kind === "update" &&
		document.documentElement.hasAttribute("data-desktop");
	const desktopNote = desktopUpdates ? (
		<Suspense fallback={null}>
			<DesktopUpdateNotice />
		</Suspense>
	) : null;
	if (!notice || inDesktop) return desktopNote;
	const text =
		notice.kind === "update"
			? "A new version is available."
			: notice.kind === "offline"
				? "You're offline. Showing the last state."
				: "Live updates are paused. Reconnecting…";
	return (
		<>
			{desktopNote}
			<div
				role="status"
				data-live-status={notice.kind}
				className="pointer-events-none fixed top-12 right-4 z-[240] max-w-[min(22rem,calc(100vw-2rem))]"
			>
				<p className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5 text-muted-foreground text-xs shadow-sm">
					<span>{text}</span>
					{notice.kind === "update" ? (
						<button
							type="button"
							className="pointer-events-auto font-medium text-foreground underline"
							onClick={() => window.location.reload()}
						>
							Reload
						</button>
					) : (
						<button
							type="button"
							className="pointer-events-auto font-medium text-foreground underline"
							onClick={() => userHubStore.retryNow()}
						>
							Retry now
						</button>
					)}
				</p>
			</div>
		</>
	);
}
