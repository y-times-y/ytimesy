import { useEffect, useRef, useState } from "react";
import {
	type BrowserPanelBridge,
	type BrowserPanelEvent,
	desktopBridge,
} from "#/domain/desktop-bridge";
import { desktopErrorMessage } from "#/domain/desktop-errors";
import {
	ArrowLeft,
	ArrowRight,
	Ellipsis,
	Hand,
	RotateCw,
	Square,
} from "./browser-icons";
import { browserWantAnswer } from "./browser-panel-open";

/**
 * The Browser tab of a chat that runs on this computer (desktop app only,
 * lazy-loaded). The page itself is drawn by the app over the content area
 * below the toolbar (packages/desktop/src/browser); this panel is the
 * address bar, the history buttons, who holds the page, and the area the
 * page is laid over. It loads arbitrary sites in a session of its own; none of
 * them gets the desktop bridge.
 */

export type BrowserPanelState = Extract<BrowserPanelEvent, { kind: "state" }>;

/** What the toolbar shows for a page state: pure, so a test can read it. */
export function browserPanelModel(state: BrowserPanelState | null) {
	const hasPage = Boolean(state?.url);
	return {
		hasPage,
		/** The native page is laid over the area only when there is one to show. */
		showPage: hasPage,
		agent: Boolean(state?.agentActive && !state.userControl),
		user: Boolean(state?.userControl),
		canGoBack: Boolean(state?.canGoBack),
		canGoForward: Boolean(state?.canGoForward),
		loading: Boolean(state?.loading),
	};
}

/** The panel's menu: closes on Escape and on a press outside it. */
function BrowserMenu({
	open,
	onOpenChange,
	onClear,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onClear: () => void;
}) {
	const root = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const outside = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) onOpenChange(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") onOpenChange(false);
		};
		document.addEventListener("pointerdown", outside);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", outside);
			document.removeEventListener("keydown", onKey);
		};
	}, [open, onOpenChange]);
	return (
		<div className="browser-menu" ref={root}>
			<button
				type="button"
				className="browser-tool"
				aria-label="Browser menu"
				title="Browser menu"
				aria-haspopup="menu"
				aria-expanded={open}
				onClick={() => onOpenChange(!open)}
			>
				<Ellipsis size={16} strokeWidth={1.5} aria-hidden="true" />
			</button>
			{open ? (
				<div className="browser-menu-list" role="menu">
					<button
						type="button"
						role="menuitem"
						title="Removes cookies, sign-ins and cache from this browser."
						onClick={() => {
							onOpenChange(false);
							onClear();
						}}
					>
						Clear browsing data
					</button>
				</div>
			) : null}
		</div>
	);
}

export function BrowserPanelView({
	state,
	address,
	error,
	menuOpen,
	onAddressChange,
	onNavigate,
	onBack,
	onForward,
	onReload,
	onTakeControl,
	onHandBack,
	onClear,
	onMenuOpenChange,
	cleared,
	areaRef,
}: {
	state: BrowserPanelState | null;
	address: string;
	error: string | null;
	menuOpen?: boolean;
	cleared?: boolean;
	onAddressChange: (value: string) => void;
	onNavigate: () => void;
	onBack: () => void;
	onForward: () => void;
	onReload: () => void;
	onTakeControl: () => void;
	onHandBack: () => void;
	onClear: () => void;
	onMenuOpenChange?: (open: boolean) => void;
	areaRef?: React.Ref<HTMLDivElement>;
}) {
	const model = browserPanelModel(state);
	return (
		<section className="browser-inspector" aria-label="Browser">
			<div className="browser-toolbar">
				<button
					type="button"
					className="browser-tool"
					aria-label="Back"
					title="Back"
					disabled={!model.canGoBack}
					onClick={onBack}
				>
					<ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
				</button>
				<button
					type="button"
					className="browser-tool"
					aria-label="Forward"
					title="Forward"
					disabled={!model.canGoForward}
					onClick={onForward}
				>
					<ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" />
				</button>
				<button
					type="button"
					className="browser-tool"
					aria-label="Reload"
					title="Reload"
					disabled={!model.hasPage}
					onClick={onReload}
				>
					<RotateCw
						size={16}
						strokeWidth={1.5}
						aria-hidden="true"
						data-spinning={model.loading || undefined}
					/>
				</button>
				<form
					className="browser-address"
					onSubmit={(event) => {
						event.preventDefault();
						onNavigate();
					}}
				>
					<input
						type="text"
						aria-label="Address"
						spellCheck={false}
						autoComplete="off"
						placeholder="Search or type an address"
						title={state?.title || undefined}
						value={address}
						onChange={(event) => onAddressChange(event.target.value)}
					/>
				</form>
				<BrowserMenu
					open={Boolean(menuOpen)}
					onOpenChange={(open) => onMenuOpenChange?.(open)}
					onClear={onClear}
				/>
			</div>
			{model.agent ? (
				<div className="browser-banner" data-kind="agent" role="status">
					<span>Agent is using this page</span>
					<button
						type="button"
						title="Take control. The agent's next browser calls fail until you hand it back."
						onClick={onTakeControl}
					>
						<Square size={12} strokeWidth={1.5} aria-hidden="true" />
						Stop
					</button>
				</div>
			) : model.user ? (
				<div className="browser-banner" data-kind="user" role="status">
					<span>You are in control</span>
					<button
						type="button"
						title="Let the agent use the page again."
						onClick={onHandBack}
					>
						<Hand size={12} strokeWidth={1.5} aria-hidden="true" />
						Hand back
					</button>
				</div>
			) : null}
			{error ? (
				<p className="browser-error" role="alert">
					{error}
				</p>
			) : cleared ? (
				<p className="browser-note" role="status">
					Browsing data cleared.
				</p>
			) : null}
			<div className="browser-area" ref={areaRef} data-empty={!model.hasPage}>
				{model.hasPage ? null : (
					<p
						className="browser-empty"
						title="Pages the agent opens appear here, and you can use them too."
					>
						Nothing open.
					</p>
				)}
			</div>
		</section>
	);
}

/** True while an overlay of the app (dialog, menu, popover) is open: the native page would cover it. */
function useOverlayOpen() {
	const [open, setOpen] = useState(false);
	useEffect(() => {
		const check = () =>
			setOpen(
				Boolean(
					document.querySelector(
						'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
					),
				),
			);
		check();
		const observer = new MutationObserver(check);
		observer.observe(document.body, { childList: true });
		return () => observer.disconnect();
	}, []);
	return open;
}

export function BrowserInspector({
	chatId,
	active,
}: {
	chatId: string;
	active: boolean;
}) {
	const bridge: BrowserPanelBridge | undefined = desktopBridge()?.browser;
	const [state, setState] = useState<BrowserPanelState | null>(null);
	const [address, setAddress] = useState("");
	const [editing, setEditing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [cleared, setCleared] = useState(false);
	const [menuOpen, setMenuOpen] = useState(false);
	const area = useRef<HTMLDivElement>(null);
	const overlay = useOverlayOpen();
	const model = browserPanelModel(state);

	useEffect(() => {
		if (!bridge) return;
		const off = bridge.onEvent((event) => {
			if (event.chatId === chatId && event.kind === "state") setState(event);
		});
		bridge.refresh(chatId);
		return off;
	}, [bridge, chatId]);

	// The address follows the page, unless the person is typing.
	useEffect(() => {
		if (!editing) setAddress(state?.url ?? "");
	}, [state?.url, editing]);

	// The page is laid over the area while the tab is shown, a page is open and nothing covers it.
	const visible = active && model.showPage && !overlay && !menuOpen;
	useEffect(() => {
		const element = area.current;
		if (!bridge || !element) return;
		if (!visible) {
			bridge.hide(chatId);
			return;
		}
		let last = "";
		const send = () => {
			const rect = element.getBoundingClientRect();
			const bounds = {
				x: rect.left,
				y: rect.top,
				width: rect.width,
				height: rect.height,
			};
			const key = `${bounds.x}|${bounds.y}|${bounds.width}|${bounds.height}`;
			if (key === last) return;
			last = key;
			bridge.show(chatId, bounds);
		};
		send();
		const observer = new ResizeObserver(send);
		observer.observe(element);
		window.addEventListener("resize", send);
		// A move without a resize (the sidebar opens) does not notify.
		const timer = window.setInterval(send, 150);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", send);
			window.clearInterval(timer);
			bridge.hide(chatId);
		};
	}, [bridge, chatId, visible]);

	if (!bridge) return null;
	return (
		<BrowserPanelView
			state={state}
			address={address}
			error={error}
			cleared={cleared}
			menuOpen={menuOpen}
			areaRef={area}
			onMenuOpenChange={setMenuOpen}
			onAddressChange={(value) => {
				setEditing(true);
				setAddress(value);
				setError(null);
			}}
			onNavigate={() => {
				setEditing(false);
				setError(null);
				void bridge.navigate(chatId, address).catch((failure: unknown) => {
					setError(
						desktopErrorMessage(failure, "Could not open that address."),
					);
				});
			}}
			onBack={() => bridge.back(chatId)}
			onForward={() => bridge.forward(chatId)}
			onReload={() => bridge.reload(chatId)}
			onTakeControl={() => bridge.takeControl(chatId)}
			onHandBack={() => bridge.handBack(chatId)}
			onClear={() => {
				void bridge.clearData().then(() => {
					setCleared(true);
					window.setTimeout(() => setCleared(false), 3000);
				});
			}}
		/>
	);
}

/**
 * Opens the Browser tab when the agent's navigation opened a page of this
 * chat (the app says so once a turn), so the person sees the UI check, but
 * only when that takes nothing from them: when they look at another tab of
 * the panel or the window is not visible, it only raises the indicator
 * (browserWantAnswer). The indicator is also raised when the person comes
 * back to a chat whose running turn opened a page. Renders nothing.
 */
export function BrowserOpener({
	chatId,
	inspectorOpen,
	activeView,
	onOpen,
	onIndicator,
}: {
	chatId: string;
	inspectorOpen: boolean;
	activeView: string;
	onOpen: () => void;
	onIndicator?: (shown: boolean) => void;
}) {
	const bridge = desktopBridge()?.browser;
	const latest = useRef({ inspectorOpen, activeView, onOpen, onIndicator });
	latest.current = { inspectorOpen, activeView, onOpen, onIndicator };
	const [indicated, setIndicated] = useState(false);
	const shown = inspectorOpen && activeView === "browser";
	useEffect(() => {
		if (!bridge) return;
		const off = bridge.onEvent((event) => {
			if (event.chatId !== chatId) return;
			const now = latest.current;
			if (event.kind === "want") {
				const answer = browserWantAnswer({
					inspectorOpen: now.inspectorOpen,
					activeView: now.activeView,
					visible: document.visibilityState === "visible",
				});
				if (answer === "open") now.onOpen();
				else if (answer === "indicate") setIndicated(true);
				return;
			}
			// The turn is over (or the person took the page): nothing to point at.
			if (!event.agentActive || event.userControl) setIndicated(false);
			else if (
				event.agentNavigated &&
				!(now.inspectorOpen && now.activeView === "browser")
			)
				setIndicated(true);
		});
		bridge.refresh(chatId);
		return off;
	}, [bridge, chatId]);
	// Looking at the page answers the indicator.
	useEffect(() => {
		if (shown) setIndicated(false);
	}, [shown]);
	const visible = indicated && !shown;
	useEffect(() => {
		latest.current.onIndicator?.(visible);
	}, [visible]);
	useEffect(() => () => latest.current.onIndicator?.(false), []);
	return null;
}

/**
 * The Browser tab: the opener while the chat can use the page, and the panel
 * itself while the tab is shown. One lazy piece, so the first load pays for
 * one dynamic import only.
 */
export function BrowserTab({
	chatId,
	shown,
	active,
	view,
	onOpen,
	onIndicator,
}: {
	chatId: string;
	shown: boolean;
	active: boolean;
	/** The panel's tab, to tell whether the person is looking at another one. */
	view: string;
	onOpen: () => void;
	/** The agent uses the browser where the person does not see it: show the indicator. */
	onIndicator?: (shown: boolean) => void;
}) {
	return (
		<>
			<BrowserOpener
				chatId={chatId}
				inspectorOpen={active}
				activeView={view}
				onOpen={onOpen}
				{...(onIndicator ? { onIndicator } : {})}
			/>
			{shown ? <BrowserInspector chatId={chatId} active={active} /> : null}
		</>
	);
}
