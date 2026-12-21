import {
	type Ref,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { CANVAS_SANDBOX, canvasDocument } from "#/domain/canvas";
import { type CanvasTheme, frameReport } from "#/domain/canvas-kit";
import { followCanvasTheme, sendCanvasTheme } from "./canvas-theme";

/**
 * One canvas document, rendered in a sandboxed frame: its scripts run in an
 * opaque origin with the offline policy at the top (CANVAS_CSP), so it can
 * never reach the app's cookies, storage, API or page. The document starts
 * with the kit's dark tokens (what the server and the first paint use) and is
 * told the app's active theme when it loads and whenever that changes.
 */
export function CanvasFrame({
	html,
	title,
	className,
	preview,
	frameRef,
	onLoad,
	fixed,
	lazy,
	inline,
	onHeight,
	initialTheme,
}: {
	html: string;
	title: string;
	className?: string;
	frameRef?: Ref<HTMLIFrameElement>;
	onLoad?: () => void;
	/** A small, inert thumbnail: loaded lazily and out of the tab order. */
	preview?: boolean;
	/** Sized to its document by the viewer: no scrollbars of its own. */
	fixed?: boolean;
	/** Loaded when it nears the screen (an inline artifact far up a long chat). */
	lazy?: boolean;
	/** An inline card: the document reports its content height through `onHeight`. */
	inline?: boolean;
	onHeight?: (height: number, overflow: boolean) => void;
	/**
	 * The theme the document is made with, so its first paint is right (a light
	 * app never shows a dark frame first). Client-only: given where the frame
	 * is not part of the server's page. Later changes are sent as messages.
	 */
	initialTheme?: CanvasTheme;
}) {
	const own = useRef<HTMLIFrameElement | null>(null);
	const attach = useCallback(
		(node: HTMLIFrameElement | null) => {
			own.current = node;
			if (typeof frameRef === "function") frameRef(node);
			else if (frameRef)
				(frameRef as { current: HTMLIFrameElement | null }).current = node;
		},
		[frameRef],
	);
	useEffect(() => {
		const frame = own.current;
		return frame ? followCanvasTheme(frame) : undefined;
	}, []);
	useEffect(() => {
		if (!onHeight) return;
		const listen = (event: MessageEvent) => {
			if (event.source !== own.current?.contentWindow) return;
			const report = frameReport(event.data);
			if (report) onHeight(report.height, report.overflow);
		};
		window.addEventListener("message", listen);
		return () => window.removeEventListener("message", listen);
	}, [onHeight]);
	// Taken once: a new theme reaches the running frame as a message, not a new document.
	const [theme] = useState(initialTheme);
	const document = useMemo(
		() => canvasDocument(html, theme, { inline }),
		[html, inline, theme],
	);
	return (
		<iframe
			ref={attach}
			onLoad={() => {
				if (own.current) sendCanvasTheme(own.current);
				onLoad?.();
			}}
			className={className}
			title={title}
			sandbox={CANVAS_SANDBOX}
			srcDoc={document}
			referrerPolicy="no-referrer"
			{...(fixed ? { scrolling: "no" } : {})}
			{...(lazy ? { loading: "lazy" as const } : {})}
			{...(preview
				? { loading: "lazy" as const, tabIndex: -1, "aria-hidden": true }
				: {})}
		/>
	);
}
