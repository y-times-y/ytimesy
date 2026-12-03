import {
	ArrowLeft,
	ArrowRight,
	Hand,
	MoreHorizontal,
	RotateCw,
	Square,
} from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import {
	type BrowserPanelBridge,
	type BrowserPanelEvent,
	desktopBridge,
} from "#/domain/desktop-bridge";
import "./browser-inspector.css";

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
				<DropdownMenu.Root open={menuOpen} onOpenChange={onMenuOpenChange}>
					<DropdownMenu.Trigger asChild>
						<button
							type="button"
							className="browser-tool"
							aria-label="Browser menu"
							title="Browser menu"
						>
							<MoreHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
						</button>
					</DropdownMenu.Trigger>
					<DropdownMenu.Portal>
						<DropdownMenu.Content
							className="recovery-menu inspector-view-menu"
							sideOffset={6}
							align="end"
						>
							<DropdownMenu.Item
								title="Removes cookies, sign-ins and cache from this browser."
								onSelect={onClear}
							>
								<span className="menu-row-label">Clear browsing data</span>
							</DropdownMenu.Item>
						</DropdownMenu.Content>
					</DropdownMenu.Portal>
				</DropdownMenu.Root>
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
					<p className="browser-empty" title="Pages the agent opens appear here, and you can use them too.">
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
						failure instanceof Error
							? failure.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, "")
							: "Could not open that address.",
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
 * Opens the Browser tab when the agent first uses the page of this chat
 * (the app says so), so the person sees it work. Renders nothing.
 */
export function BrowserOpener({
	chatId,
	onOpen,
}: {
	chatId: string;
	onOpen: () => void;
}) {
	const bridge = desktopBridge()?.browser;
	const open = useRef(onOpen);
	open.current = onOpen;
	useEffect(() => {
		if (!bridge) return;
		return bridge.onEvent((event) => {
			if (event.chatId === chatId && event.kind === "want") open.current();
		});
	}, [bridge, chatId]);
	return null;
}
