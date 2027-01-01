import { Blocks, Ellipsis, X } from "lucide-react";
import { Component, type ReactNode, useEffect, useMemo, useState } from "react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import { chordMatches } from "#/domain/keyboard-shortcuts";
import {
	type ProjectChats,
	recentSidebarChats,
	type SidebarChat,
} from "#/domain/sidebar-chats";
import {
	type CommandPaletteItem,
	currentShortcutPlatform,
} from "../app/keyboard-shortcuts";
import { modRuntime } from "./mod-host";
import { SurfaceFrame } from "./mod-surface-frame";
import {
	type ModThread,
	overlaysHidden,
	threadBadgeKey,
	threadBadges,
} from "./mod-surface-services";
import { useSurfaceSlots } from "./mod-surfaces-store";

/**
 * The small API 2 slots: command palette rows (and their shortcuts), thread
 * row badges and menu entries, actions on selected text, the overlay layer
 * and the message box's mod menu. Each sits in its own boundary: a slot that
 * throws shows nothing and the built-in UI around it keeps working. Clicks
 * are the mod's "action" event in its logic file, with only what the person
 * pointed at.
 */

class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? null : this.props.children;
	}
}

const act = (folder: string, data: Record<string, unknown>) =>
	modRuntime.emit("action", data, folder);

// ---- command palette ----------------------------------------------------------------------------

/** The mods' rows for the command palette (group "Mods"). */
export function useModPaletteItems(): readonly CommandPaletteItem[] {
	const { paletteCommands } = useSurfaceSlots();
	return useMemo(
		() =>
			paletteCommands.map(({ mod, slot, key }) => ({
				id: `mod:${key}`,
				group: "Mods" as const,
				label: slot.title,
				detail: mod.manifest.name,
				...(slot.shortcut ? { chord: slot.shortcut } : {}),
				run: () => act(mod.folder, { slot: slot.id }),
			})),
		[paletteCommands],
	);
}

/** The mods' palette shortcuts, bound on the page (each holds Mod, so typing never fires one). */
function PaletteShortcuts() {
	const { paletteCommands } = useSurfaceSlots();
	useEffect(() => {
		const bound = paletteCommands.filter(({ slot }) => slot.shortcut);
		if (!bound.length) return;
		const platform = currentShortcutPlatform();
		const listener = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.repeat) return;
			const hit = bound.find(
				({ slot }) =>
					slot.shortcut && chordMatches(slot.shortcut, event, platform),
			);
			if (!hit) return;
			event.preventDefault();
			act(hit.mod.folder, { slot: hit.slot.id });
		};
		window.addEventListener("keydown", listener);
		return () => window.removeEventListener("keydown", listener);
	}, [paletteCommands]);
	return null;
}

// ---- thread rows ----------------------------------------------------------------------------------

function ThreadExtras(props: {
	readonly chatId: string;
	readonly title: string;
	readonly badgesOnly?: boolean;
}) {
	const { threadBadges: badgeSlots, threadActions } = useSurfaceSlots();
	threadBadges.useVersion();
	const [open, setOpen] = useState(false);
	const badges = badgeSlots.flatMap(({ key }) => {
		const badge = threadBadges.get(threadBadgeKey(key, props.chatId));
		return badge ? [{ key, ...badge }] : [];
	});
	const menu = !props.badgesOnly && threadActions.length > 0;
	if (!badges.length && !menu) return null;
	return (
		<>
			{badges.map((badge) => (
				<span
					key={badge.key}
					className="mod-thread-badge"
					data-tone={badge.tone}
					data-mod-slot={badge.key}
				>
					{badge.text}
				</span>
			))}
			{menu ? (
				<Popover open={open} onOpenChange={setOpen}>
					<PopoverTrigger asChild>
						<button
							type="button"
							className="sidebar-chat-archive mod-thread-menu"
							aria-label={`More for ${props.title}`}
							title="More"
							data-mod-thread-menu={props.chatId}
							onClick={(event) => event.stopPropagation()}
						>
							<Ellipsis size={14} strokeWidth={1.5} />
						</button>
					</PopoverTrigger>
					<PopoverContent
						align="start"
						sideOffset={4}
						className="mod-menu"
						onKeyDown={(event) => event.stopPropagation()}
					>
						{threadActions.map(({ mod, slot, key }) => (
							<button
								key={key}
								type="button"
								className="mod-menu-item"
								data-mod-slot={key}
								onClick={() => {
									setOpen(false);
									act(mod.folder, {
										slot: slot.id,
										thread: { id: props.chatId, title: props.title },
									});
								}}
							>
								{slot.title}
							</button>
						))}
					</PopoverContent>
				</Popover>
			) : null}
		</>
	);
}

/** Mods' badges and menu on one thread row of the sidebar; a Super agent's row takes the badges only. */
export function ModThreadRowExtras(props: {
	readonly chatId: string;
	readonly title: string;
	readonly badgesOnly?: boolean;
}) {
	return (
		<Quiet>
			<ThreadExtras {...props} />
		</Quiet>
	);
}

/** A sidebar chat as a mod with "threads.read" sees it. */
export function modThreadOf(
	chat: SidebarChat,
	project: string | null,
): ModThread {
	const updated = chat.updatedAt ? Date.parse(chat.updatedAt) : Number.NaN;
	return {
		id: chat.id,
		title: chat.title,
		project,
		status:
			chat.turnStatus === "running" || chat.workingSince
				? "working"
				: chat.waitingOn
					? "needs-you"
					: "idle",
		updatedAt: Number.isFinite(updated) ? updated : 0,
	};
}

/**
 * Every thread of these projects as a mod sees it: the ones the sidebar's
 * Threads list shows, newest first, so never a project's Super agent chat
 * (its stored title can be an internal wake).
 */
export function modThreadsOf<P extends { readonly id: string }>(
	groups: readonly ProjectChats<P>[],
	nameOf: (project: P) => string | null,
): readonly ModThread[] {
	return recentSidebarChats(groups).map(({ chat, project }) =>
		modThreadOf(chat, nameOf(project)),
	);
}

// ---- selected text ------------------------------------------------------------------------------

const MAX_SELECTION = 4000;

type Selected = {
	readonly text: string;
	readonly role: string;
	readonly top: number;
	readonly left: number;
};

/** The text selected inside one message, and where to show the actions; null otherwise. */
function selectedInMessage(): Selected | null {
	const selection = window.getSelection();
	if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
	const text = selection.toString().trim();
	if (!text || text.length > MAX_SELECTION) return null;
	const message = (node: Node | null) =>
		(node instanceof Element ? node : node?.parentElement)?.closest(
			'[data-slot="message"]',
		) ?? null;
	const from = message(selection.anchorNode);
	if (!from || from !== message(selection.focusNode)) return null;
	const rect = selection.getRangeAt(0).getBoundingClientRect();
	if (!rect.width && !rect.height) return null;
	const above = rect.top > 52;
	return {
		text,
		role: from.getAttribute("data-role") ?? "assistant",
		top: above ? rect.top - 40 : rect.bottom + 8,
		left: Math.max(
			8,
			Math.min(window.innerWidth - 8, rect.left + rect.width / 2),
		),
	};
}

function SelectionActions() {
	const { selectionActions } = useSurfaceSlots();
	const [selected, setSelected] = useState<Selected | null>(null);
	useEffect(() => {
		if (!selectionActions.length) return;
		let frame = 0;
		const read = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => setSelected(selectedInMessage()));
		};
		document.addEventListener("selectionchange", read);
		window.addEventListener("scroll", read, true);
		window.addEventListener("resize", read);
		return () => {
			cancelAnimationFrame(frame);
			document.removeEventListener("selectionchange", read);
			window.removeEventListener("scroll", read, true);
			window.removeEventListener("resize", read);
			setSelected(null);
		};
	}, [selectionActions]);
	if (!selected || !selectionActions.length) return null;
	return (
		<div
			className="mod-selection-actions"
			role="toolbar"
			aria-label="Actions on the selected text"
			style={{ top: selected.top, left: selected.left }}
			// Keeps the selection: a press here must not clear it before the click.
			onPointerDown={(event) => event.preventDefault()}
		>
			{selectionActions.map(({ mod, slot, key }) => (
				<button
					key={key}
					type="button"
					className="mod-selection-action"
					data-mod-slot={key}
					onClick={() => {
						act(mod.folder, {
							slot: slot.id,
							selection: { text: selected.text, role: selected.role },
						});
						window.getSelection()?.removeAllRanges();
						setSelected(null);
					}}
				>
					{slot.title}
				</button>
			))}
		</div>
	);
}

// ---- overlays -----------------------------------------------------------------------------------

function Overlays() {
	const { overlays } = useSurfaceSlots();
	overlaysHidden.useVersion();
	const shown = overlays.filter(({ key }) => !overlaysHidden.get(key));
	if (!shown.length) return null;
	return (
		<div className="mod-overlay-layer">
			{shown.map(({ mod, slot, key }) => (
				<section
					key={key}
					className="mod-overlay"
					data-mod-overlay={key}
					aria-label={slot.title}
				>
					<header className="mod-overlay-head">
						<span className="mod-overlay-title">{slot.title}</span>
						<button
							type="button"
							className="mod-overlay-close"
							aria-label={`Close ${slot.title}`}
							title="Close"
							onClick={() => overlaysHidden.set(key, true)}
						>
							<X size={14} strokeWidth={1.5} />
						</button>
					</header>
					<SurfaceFrame
						mod={mod}
						entry={slot.entry}
						title={slot.title}
						slotKey={key}
						className="mod-overlay-frame"
						autoHeight={{ min: 48, max: 440 }}
					/>
				</section>
			))}
		</div>
	);
}

// ---- composer menu ------------------------------------------------------------------------------

function ComposerMenu() {
	const { composerMenu } = useSurfaceSlots();
	const [open, setOpen] = useState(false);
	if (!composerMenu.length) return null;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="composer-control mod-composer-menu"
					aria-label="Mod actions"
					title="Mod actions"
					data-mod-composer-menu=""
				>
					<Blocks size={16} strokeWidth={1.5} />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				side="top"
				sideOffset={6}
				className="mod-menu"
				onKeyDown={(event) => event.stopPropagation()}
			>
				{composerMenu.map(({ mod, slot, key }) => (
					<button
						key={key}
						type="button"
						className="mod-menu-item"
						data-mod-slot={key}
						onClick={() => {
							setOpen(false);
							act(mod.folder, { slot: slot.id });
						}}
					>
						{slot.title}
						<span className="mod-menu-detail">{mod.manifest.name}</span>
					</button>
				))}
			</PopoverContent>
		</Popover>
	);
}

/** The mods' entries in the message box's menu (nothing without one). */
export function ModComposerMenu() {
	return (
		<Quiet>
			<ComposerMenu />
		</Quiet>
	);
}

/** The app-wide parts, mounted once by ModSurfacesHost: shortcuts, the selection bar, overlays. */
export function ModAppLayer() {
	return (
		<>
			<Quiet>
				<PaletteShortcuts />
			</Quiet>
			<Quiet>
				<SelectionActions />
			</Quiet>
			<Quiet>
				<Overlays />
			</Quiet>
		</>
	);
}
