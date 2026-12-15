/**
 * A stand-in for the Mac helper, for a driven run (YTIMESY_DEV_COMPUTER_FAKE=1,
 * never in an installed build): it answers like the real one, in memory, with
 * two apps, so a journey can turn computer use on and watch the agent use it on
 * any system. Nothing on the computer is looked at or driven.
 */
import type { StartedHelper } from "./launchd.ts";
import type { LineTransport } from "./mcp-client.ts";

export const DEV_HELPER_APPS = [
	{
		displayName: "Premiere Pro",
		id: "com.adobe.PremierePro",
		isRunning: true,
		pid: 101,
	},
	{ displayName: "Notes", id: "com.apple.Notes", isRunning: true, pid: 102 },
] as const;

export async function startDevHelper(): Promise<StartedHelper> {
	let onLine: (line: string) => void = () => undefined;
	let onClose: () => void = () => undefined;
	const transport: LineTransport = {
		send(line) {
			const message = JSON.parse(line) as {
				id?: number;
				method: string;
				params?: { name?: string };
			};
			if (message.id === undefined) return;
			const tool = message.method === "tools/call" ? message.params?.name : "";
			const result =
				tool === "permissions"
					? {
							content: [],
							structuredContent: {
								accessibility: true,
								screen_recording: true,
							},
						}
					: tool === "list_apps"
						? {
								content: [],
								structuredContent: {
									apps: DEV_HELPER_APPS,
									total: DEV_HELPER_APPS.length,
								},
							}
						: tool === "get_app_state"
							? {
									content: [],
									structuredContent: { text: "1 AXWindow Effects panel" },
								}
							: { serverInfo: { name: "dev-helper" }, content: [] };
			queueMicrotask(() =>
				onLine(JSON.stringify({ jsonrpc: "2.0", id: message.id, result })),
			);
		},
		onLine: (callback) => {
			onLine = callback;
		},
		onClose: (callback) => {
			onClose = callback;
		},
		close: () => onClose(),
	};
	return { transport, stderr: () => "", stop: async () => undefined };
}
