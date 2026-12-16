import {
	Blocks,
	BookOpen,
	CalendarDays,
	ChartColumn,
	ListChecks,
	type LucideIcon,
	NotebookPen,
	Star,
	Zap,
} from "lucide-react";
import { Component, type ReactNode, useSyncExternalStore } from "react";
import type { ModPageIcon } from "#/domain/mod-surface-slots";
import { SurfaceFrame } from "./mod-surface-frame";
import { pageBadges } from "./mod-surface-services";
import { useSurfaceSlots } from "./mod-surfaces-store";

/**
 * Full mod pages: an entry in the left sidebar's navigation (with the count
 * the mod sets, if any) that opens the mod's page full width in the main
 * area, in place of the chat, like Memory. Which page is open lives here;
 * the workspace shows it and closes it when the person goes elsewhere.
 */

let openKey: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

export const modFullPage = {
	open(key: string) {
		if (openKey === key) return;
		openKey = key;
		for (const listener of listeners) listener();
	},
	close() {
		if (openKey === null) return;
		openKey = null;
		for (const listener of listeners) listener();
	},
	get: () => openKey,
};

/** The open mod page's key, while its mod still has it (null otherwise). */
export function useOpenModPage(): string | null {
	const key = useSyncExternalStore(
		subscribe,
		() => openKey,
		() => null,
	);
	const { pages } = useSurfaceSlots();
	return key && pages.some((page) => page.key === key) ? key : null;
}

const ICONS: Record<ModPageIcon, LucideIcon> = {
	blocks: Blocks,
	notebook: NotebookPen,
	chart: ChartColumn,
	list: ListChecks,
	calendar: CalendarDays,
	star: Star,
	bolt: Zap,
	book: BookOpen,
};

/** A slot that throws shows nothing; the built-in navigation around it keeps working. */
class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
	state = { failed: false };
	static getDerivedStateFromError() {
		return { failed: true };
	}
	render() {
		return this.state.failed ? null : this.props.children;
	}
}

function NavItems(props: { readonly onOpen?: () => void }) {
	const { pages } = useSurfaceSlots();
	const open = useOpenModPage();
	pageBadges.useVersion();
	return (
		<>
			{pages.map(({ slot, key }) => {
				const Icon = ICONS[slot.icon];
				const count = pageBadges.get(key);
				return (
					<button
						key={key}
						type="button"
						className="sidebar-nav-item"
						data-mod-page-entry={key}
						aria-current={open === key ? "page" : undefined}
						onClick={() => {
							modFullPage.open(key);
							props.onOpen?.();
						}}
					>
						<Icon size={16} strokeWidth={1.5} />
						{slot.title}
						{count ? (
							<span
								className="sidebar-nav-badge"
								role="img"
								aria-label={`${count} in ${slot.title}`}
							>
								{count > 99 ? "99+" : count}
							</span>
						) : null}
					</button>
				);
			})}
		</>
	);
}

/** The mods' entries in the sidebar's navigation, after the app's own. */
export function ModPageNavItems(props: { readonly onOpen?: () => void }) {
	return (
		<Quiet>
			<NavItems {...props} />
		</Quiet>
	);
}

function Page() {
	const key = useOpenModPage();
	const { pages } = useSurfaceSlots();
	const placed = pages.find((page) => page.key === key);
	if (!placed) return null;
	return (
		<section
			className="mod-full-page"
			data-mod-slot={placed.key}
			aria-label={placed.slot.title}
		>
			<SurfaceFrame
				key={placed.key}
				mod={placed.mod}
				entry={placed.slot.entry}
				title={placed.slot.title}
				slotKey={placed.key}
				className="mod-full-page-frame"
			/>
		</section>
	);
}

/** The open mod page, filling the main area (nothing when none is open). */
export function ModFullPage() {
	return (
		<Quiet>
			<Page />
		</Quiet>
	);
}
