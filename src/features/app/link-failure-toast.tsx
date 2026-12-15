import { useEffect } from "react";
import { toast } from "sonner";
import { desktopBridge } from "#/domain/desktop-bridge";

type Failure = { url: string; reason: "failed" | "blocked" };

/** The link as one short line: host and path, never the whole query. */
export function shortLink(url: string) {
	try {
		const parsed = new URL(url);
		if (parsed.protocol === "mailto:") return parsed.pathname;
		const path = `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
		return path.length > 60 ? `${path.slice(0, 59)}…` : path;
	} catch {
		return url.length > 60 ? `${url.slice(0, 59)}…` : url;
	}
}

/** The toast for a link that did not open: the link, Copy, and Open to try again. */
export function showLinkFailure(
	failure: Failure,
	open: (url: string) => Promise<boolean>,
) {
	const id = `link-${failure.url}`;
	toast.error(
		failure.reason === "blocked" ? "Can't open this link" : "Link didn't open",
		{
			id,
			description: shortLink(failure.url),
			duration: 12_000,
			// Sonner's two buttons: Open (the action) and Copy.
			action: {
				label: "Open",
				onClick: () => {
					void open(failure.url)
						.catch(() => false)
						.then((ok) => {
							if (!ok) showLinkFailure(failure, open);
						});
				},
			},
			cancel: {
				label: "Copy",
				onClick: () => {
					void navigator.clipboard
						.writeText(failure.url)
						.then(() => toast.success("Link copied", { id }))
						.catch(() => toast.error("Couldn't copy the link", { id }));
				},
			},
		},
	);
}

/** Desktop app: shows a toast whenever a clicked link did not reach the browser. */
export function LinkFailureToasts() {
	useEffect(() => {
		const desktop = desktopBridge();
		const openLink = desktop?.openLink;
		if (!desktop?.onLinkFailed || !openLink) return;
		return desktop.onLinkFailed((failure) =>
			showLinkFailure(failure, (url) => openLink.call(desktop, url)),
		);
	}, []);
	return null;
}
