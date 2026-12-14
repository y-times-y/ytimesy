import { useEffect, useMemo } from "react";
import type { ModSlots } from "#/domain/mod-registry";
import {
	NO_SURFACE_SLOTS,
	type SurfaceSlots,
} from "#/domain/mod-surface-registry";
import { useCustomizationOn } from "./customization-flag";
import { ModAppLayer } from "./mod-small-slots";
import { surfaceSlotsStore } from "./mod-surfaces-store";

/**
 * Mounted once by ModHost: publishes where the running mods' API 2
 * surfaces go (mod-surfaces-store.ts), so each reply and row reads one
 * value, and draws the app-wide ones.
 */
export function ModSurfacesHost(props: { readonly slots: ModSlots }) {
	const { slots } = props;
	// The customization flag (customization-flag.tsx): off, no surface shows.
	const on = useCustomizationOn();
	const surfaces = useMemo<SurfaceSlots>(
		() =>
			!on
				? NO_SURFACE_SLOTS
				: {
						replyBlocks: slots.replyBlocks,
						pages: slots.pages,
						paletteCommands: slots.paletteCommands,
						threadBadges: slots.threadBadges,
						threadActions: slots.threadActions,
						selectionActions: slots.selectionActions,
						overlays: slots.overlays,
						composerMenu: slots.composerMenu,
					},
		[slots, on],
	);
	useEffect(() => surfaceSlotsStore.set(surfaces), [surfaces]);
	return on ? <ModAppLayer /> : null;
}
