/**
 * A stand-in for the Mac helper, for a driven run (YTIMESY_DEV_COMPUTER_FAKE=1,
 * never in an installed build): it answers like the real one, in memory, with
 * two apps, so a journey can turn computer use on and watch the agent use it on
 * any system. Nothing on the computer is looked at or driven.
 */
import { readFileSync } from "node:fs";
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

/** What "macOS" allows: everything, or what the journey's file says now (YTIMESY_DEV_COMPUTER_ALLOWED). */
function devPermissions() {
	const file = process.env.YTIMESY_DEV_COMPUTER_ALLOWED;
	if (!file) return { accessibility: true, screen_recording: true };
	let allowed = "";
	try {
		allowed = readFileSync(file, "utf8");
	} catch {
		// Nothing allowed yet.
	}
	return {
		accessibility: allowed.includes("accessibility"),
		screen_recording: allowed.includes("screen"),
	};
}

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
							structuredContent: devPermissions(),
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
