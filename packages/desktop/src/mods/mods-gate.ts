import type { IpcMainInvokeEvent } from "electron";
import { CHANNELS } from "../channels.ts";

/**
 * The customization flag on the desktop (src/domain/customization-flag.ts).
 * The app does not decide it: the server does, and the page calls the mods
 * bridge only while it is on (src/features/mods/customization-flag.tsx). So
 * the mods service (the mods folder and its watcher, safe mode, plugin
 * processes and their tools for chats) starts on the page's first call, never
 * at launch. Flipping the flag needs no desktop release.
 */
export const MODS_CHANNELS = [
	CHANNELS.modsRead,
	CHANNELS.modsPrepareCustomize,
	CHANNELS.modsUndo,
	CHANNELS.modsHistory,
	CHANNELS.modsRestore,
	CHANNELS.modsSetSafeMode,
	CHANNELS.modsSetReviewBig,
	CHANNELS.modsSafeModeShortcut,
	CHANNELS.modsMarkGood,
	CHANNELS.modsCrashed,
	CHANNELS.modsSetOn,
	CHANNELS.modsReset,
	CHANNELS.modsRemove,
	CHANNELS.modsAdd,
	CHANNELS.modsPreviewInstall,
	CHANNELS.modsConfirmInstall,
	CHANNELS.modsCancelInstall,
	CHANNELS.modsFetch,
	CHANNELS.pluginsSetAllowed,
	CHANNELS.pluginsTrust,
	CHANNELS.modsDataGet,
	CHANNELS.modsDataCall,
	CHANNELS.modsPluginApprovalAnswer,
	CHANNELS.modsSetAutoApprovePlugins,
] as const;

type Handler = (event: IpcMainInvokeEvent, value: unknown) => unknown;
type Ipc = { handle(channel: string, run: Handler): void };

export function lazyMods<Service>(input: {
	readonly ipc: Ipc;
	/** Throws unless the sender is the app's own page. */
	readonly fromApp: (event: IpcMainInvokeEvent) => void;
	/** Starts the service, registering its handlers on the IPC it is given; null: it could not start. */
	readonly start: (ipc: Ipc) => Promise<Service | null>;
	readonly onStarted?: (service: Service) => void;
}) {
	const handlers = new Map<string, Handler>();
	let service: Service | null = null;
	let starting: Promise<Service | null> | undefined;
	const ensure = () => {
		starting ??= input
			.start({ handle: (channel, run) => handlers.set(channel, run) })
			.then((started) => {
				service = started;
				if (started) input.onStarted?.(started);
				return started;
			});
		return starting;
	};
	for (const channel of MODS_CHANNELS)
		input.ipc.handle(channel, async (event, value) => {
			// Another page never starts anything.
			input.fromApp(event);
			// A key press is not the page asking: with customization off it reaches
			// the page (the main process lets it through) and must stay inert.
			if (channel === CHANNELS.modsSafeModeShortcut && !starting) return null;
			const started = await ensure();
			const run = handlers.get(channel);
			if (!started || !run)
				throw new Error("Customizations are not available.");
			return run(event, value);
		});
	return { service: () => service };
}
