import { Hand, MousePointerClick } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BrowserLine } from "#/domain/remote-channel";
import type { RemoteBrowserAccess } from "./remote-browser";

type Frame = Extract<BrowserLine, { kind: "frame" }>;

/** Keys the page should get as keys (the rest of a keyboard types text). */
const KEYS = new Set([
	"Enter",
	"Backspace",
	"Tab",
	"Escape",
	"Delete",
	"ArrowLeft",
	"ArrowRight",
	"ArrowUp",
	"ArrowDown",
	"Home",
	"End",
	"PageUp",
	"PageDown",
]);

/** Where a point on the picture is on the page (its CSS pixels): the picture is fitted, centered. */
export function pagePoint(
	at: { x: number; y: number },
	box: { left: number; top: number; width: number; height: number },
	page: { width: number; height: number },
) {
	if (!page.width || !page.height || !box.width || !box.height) return null;
	const scale = Math.min(box.width / page.width, box.height / page.height);
	const x = (at.x - box.left - (box.width - page.width * scale) / 2) / scale;
	const y = (at.y - box.top - (box.height - page.height * scale) / 2) / scale;
	if (x < 0 || y < 0 || x > page.width || y > page.height) return null;
	return { x: Math.round(x), y: Math.round(y) };
}

/**
 * The Browser tab of a chat on another computer: the chat's page in the
 * built-in browser of the app there, as a picture that follows the page, and
 * Take control (Control browser, granted on that computer) to click, scroll
 * and type in it and go to an address. Hand back gives it to the agent again.
 */
export default function RemoteBrowserInspector({
	browser,
}: {
	browser: RemoteBrowserAccess;
}) {
	const [frame, setFrame] = useState<Frame | null>(null);
	const [age, setAge] = useState<number | null>(null);
	const [empty, setEmpty] = useState(false);
	const [ended, setEnded] = useState<string | null>(null);
	/** Why, as the computer or relay said it (diagnostics and tests read it). */
	const [endCode, setEndCode] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [controlling, setControlling] = useState(false);
	const [address, setAddress] = useState("");
	const [busy, setBusy] = useState(false);
	const [generation, setGeneration] = useState(0);
	const holding = useRef(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: generation watches again (Try again).
	useEffect(() => {
		setEnded(null);
		setEndCode(null);
		return browser.watch({
			onLine: (line) => {
				if (line.kind === "frame") {
					setFrame(line);
					setEmpty(false);
					setAge(Math.max(0, Date.now() - line.at));
				} else if (line.kind === "empty") {
					setFrame(null);
					setEmpty(true);
				}
			},
			onEnd: (reason, code) => {
				setEnded(reason);
				setEndCode(code);
				setControlling(false);
				holding.current = false;
			},
		});
	}, [browser, generation]);

	// Leaving the tab (another chat, another view) hands the page back.
	useEffect(
		() => () => {
			if (holding.current) void browser.control(false).catch(() => undefined);
			holding.current = false;
		},
		[browser],
	);

	const toggle = async () => {
		setBusy(true);
		setNotice(null);
		try {
			await browser.control(!controlling);
			holding.current = !controlling;
			setControlling(!controlling);
			if (!controlling) setAddress(frame?.url ?? "");
		} catch (failure) {
			setNotice(
				failure instanceof Error ? failure.message : "It did not work.",
			);
		} finally {
			setBusy(false);
		}
	};

	const at = (event: { clientX: number; clientY: number }, image: Element) =>
		frame
			? pagePoint(
					{ x: event.clientX, y: event.clientY },
					image.getBoundingClientRect(),
					frame,
				)
			: null;

	return (
		<section
			className="browser-inspector remote-browser"
			aria-label="Browser"
			data-end-code={endCode ?? undefined}
		>
			<div className="browser-toolbar">
				{controlling ? (
					<form
						className="browser-address"
						onSubmit={(event) => {
							event.preventDefault();
							setNotice(null);
							void browser
								.navigate(address)
								.catch((failure) =>
									setNotice(
										failure instanceof Error
											? failure.message
											: "It did not work.",
									),
								);
						}}
					>
						<input
							type="text"
							aria-label="Address"
							spellCheck={false}
							autoComplete="off"
							placeholder="Type an address"
							value={address}
							onChange={(event) => setAddress(event.target.value)}
						/>
					</form>
				) : (
					<span
						className="browser-address remote-browser-url"
						title={frame?.title || undefined}
					>
						{frame?.url ?? ""}
					</span>
				)}
				<button
					type="button"
					className="browser-tool remote-browser-control"
					disabled={busy || Boolean(ended)}
					title={
						controlling
							? "Let the agent use the page again."
							: "Click and type in this page. The agent waits until you hand it back."
					}
					onClick={() => void toggle()}
				>
					{controlling ? (
						<Hand size={14} strokeWidth={1.5} aria-hidden="true" />
					) : (
						<MousePointerClick size={14} strokeWidth={1.5} aria-hidden="true" />
					)}
					{controlling ? "Hand back" : "Take control"}
				</button>
			</div>
			{notice || (frame && ended) ? (
				<p className="browser-error" role="alert">
					{notice ?? ended}
				</p>
			) : null}
			<div
				className="browser-area remote-browser-area"
				data-empty={!frame}
				data-controlling={controlling || undefined}
				// The page's keys go to the computer while in control.
				role="application"
				aria-label="The page on your computer"
				tabIndex={controlling ? 0 : -1}
				onKeyDown={(event) => {
					if (!controlling) return;
					const modified = event.ctrlKey || event.metaKey;
					if (event.key.length === 1 && !modified)
						browser.input({ type: "text", text: event.key });
					else if (KEYS.has(event.key) || (event.key.length === 1 && modified))
						browser.input({
							type: "key",
							key: event.key,
							...(event.shiftKey ? { shift: true } : {}),
							...(event.ctrlKey ? { ctrl: true } : {}),
							...(event.altKey ? { alt: true } : {}),
							...(event.metaKey ? { meta: true } : {}),
						});
					else return;
					event.preventDefault();
				}}
				onPaste={(event) => {
					if (!controlling) return;
					const text = event.clipboardData.getData("text").slice(0, 4096);
					if (text) browser.input({ type: "text", text });
					event.preventDefault();
				}}
			>
				{frame ? (
					// biome-ignore lint/a11y/useKeyWithClickEvents: keys are taken by the area around it.
					<img
						className="remote-browser-frame"
						src={`data:${frame.mime};base64,${frame.data}`}
						alt={frame.title || "The page on your computer"}
						draggable={false}
						data-frame-at={frame.at}
						data-frame-age={age ?? undefined}
						data-page-width={frame.width}
						data-page-height={frame.height}
						onClick={(event) => {
							if (!controlling) return;
							(
								event.currentTarget.parentElement as HTMLElement | null
							)?.focus();
							const point = at(event, event.currentTarget);
							if (point) browser.input({ type: "click", ...point });
						}}
						onWheel={(event) => {
							if (!controlling) return;
							const point = at(event, event.currentTarget);
							if (point)
								browser.input({
									type: "scroll",
									...point,
									dx: Math.round(event.deltaX),
									dy: Math.round(event.deltaY),
								});
						}}
					/>
				) : (
					<div className="browser-empty">
						<p>
							{ended ??
								(empty
									? "No page is open for this chat on your computer."
									: "Reading the page on your computer…")}
						</p>
						{ended ? (
							<button
								type="button"
								className="browser-tool"
								onClick={() => setGeneration((value) => value + 1)}
							>
								Try again
							</button>
						) : null}
					</div>
				)}
			</div>
		</section>
	);
}
