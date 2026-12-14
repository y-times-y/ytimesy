import { useEffect, useMemo } from "react";
import type { ModSlots } from "#/domain/mod-registry";
import type { SurfaceSlots } from "#/domain/mod-surface-registry";
import { ModAppLayer } from "./mod-small-slots";
import { surfaceSlotsStore } from "./mod-surfaces-store";

/**
 * Mounted once by ModHost: publishes where the running mods' API 2
 * surfaces go (mod-surfaces-store.ts), so each reply and row reads one
 * value, and draws the app-wide ones.
 */
export function ModSurfacesHost(props: { readonly slots: ModSlots }) {
	const { slots } = props;
	const surfaces = useMemo<SurfaceSlots>(
		() => ({
			replyBlocks: slots.replyBlocks,
			pages: slots.pages,
			paletteCommands: slots.paletteCommands,
			threadBadges: slots.threadBadges,
			threadActions: slots.threadActions,
			selectionActions: slots.selectionActions,
			overlays: slots.overlays,
			composerMenu: slots.composerMenu,
		}),
		[slots],
	);
	useEffect(() => surfaceSlotsStore.set(surfaces), [surfaces]);
	return <ModAppLayer />;
}
