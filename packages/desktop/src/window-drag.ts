/**
 * Moves the window with the cursor while the page holds a press on the empty
 * top bar (macOS; no -webkit-app-region). Main polls the cursor on a short
 * interval, so there is no per-mousemove IPC. The page ends the drag on the
 * release; main also ends it on blur, on close, and after a safety timeout.
 */

export interface DragPoint {
	readonly x: number;
	readonly y: number;
}
export interface DragBounds extends DragPoint {
	readonly width: number;
	readonly height: number;
}

/** The part of a BrowserWindow the drag uses. */
export interface DragWindow {
	isDestroyed(): boolean;
	isFullScreen(): boolean;
	isMaximized(): boolean;
	getBounds(): DragBounds;
	setBounds(bounds: DragBounds): void;
	maximize(): void;
	unmaximize(): void;
	minimize(): void;
	once(event: "closed" | "blur", listener: () => void): unknown;
	removeListener(event: "closed" | "blur", listener: () => void): unknown;
}

export interface WindowDragDeps {
	cursor(): DragPoint;
	/** The user's "double-click a window's title bar" choice; undefined = zoom. */
	doubleClickAction(): string | undefined;
	intervalMs?: number;
	timeoutMs?: number;
}

export function createWindowDrag(deps: WindowDragDeps) {
	const intervalMs = deps.intervalMs ?? 12;
	const timeoutMs = deps.timeoutMs ?? 60_000;
	const sessions = new Map<DragWindow, () => void>();

	function end(window: DragWindow) {
		sessions.get(window)?.();
	}

	function start(window: DragWindow) {
		end(window);
		if (window.isDestroyed() || window.isFullScreen()) return;
		const origin = window.getBounds();
		const from = deps.cursor();
		let last = { x: origin.x, y: origin.y };
		const stop = () => {
			clearInterval(interval);
			clearTimeout(timeout);
			window.removeListener("closed", stop);
			window.removeListener("blur", stop);
			sessions.delete(window);
		};
		const interval = setInterval(() => {
			if (window.isDestroyed()) return stop();
			const now = deps.cursor();
			const x = origin.x + now.x - from.x;
			const y = origin.y + now.y - from.y;
			if (x === last.x && y === last.y) return;
			last = { x, y };
			// The size stays the one the drag began with.
			window.setBounds({ x, y, width: origin.width, height: origin.height });
		}, intervalMs);
		const timeout = setTimeout(stop, timeoutMs);
		window.once("closed", stop);
		window.once("blur", stop);
		sessions.set(window, stop);
	}

	/** A double-click on the empty bar: what the macOS preference says. */
	function doubleClick(window: DragWindow) {
		end(window);
		if (window.isDestroyed() || window.isFullScreen()) return;
		const action = deps.doubleClickAction();
		if (action === "None") return;
		if (action === "Minimize") return window.minimize();
		if (window.isMaximized()) window.unmaximize();
		else window.maximize();
	}

	return {
		start,
		end,
		doubleClick,
		active: (window: DragWindow) => sessions.has(window),
	};
}
