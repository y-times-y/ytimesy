/**
 * "Your Mac is low on memory": what the desktop app reads of this computer's
 * memory, and when a new chat asks before it starts here (low-memory-card.tsx).
 * The system decides what low means (macOS's own warning level); nothing here
 * counts agents or picks a limit. Work that runs is never touched.
 */
export type MemoryLoad = {
	/** macOS's own verdict: it warns, or it is about to stop apps. */
	readonly level: "warning" | "critical";
	readonly totalBytes: number;
	/** In use by everything on the computer, as Activity Monitor counts it. */
	readonly usedBytes: number;
	/** Agents working in ytimesy now, with what each started for itself. */
	readonly agents: { readonly count: number; readonly bytes: number };
	/** Commands agents left running (a dev server), and what those started. */
	readonly servers: { readonly bytes: number };
	/** The GitHub repository (`owner/name`) of the folder the chat would work in; it stays in the page. */
	readonly repository?: string | null;
};

const MB = 1024 * 1024;
/** One agent with its helper programs, when none runs here to measure (seen: 340 to 490 MB). */
const AGENT_BYTES = 400 * MB;
/** After "Run here anyway" the question rests this long, unless it gets worse. */
export const LOW_MEMORY_QUIET_MS = 60 * 60_000;

export type LowMemoryAnswer = {
	readonly at: number;
	readonly level: MemoryLoad["level"];
};

export function asksBeforeStartingHere(input: {
	readonly load: MemoryLoad | null;
	readonly answered: LowMemoryAnswer | null;
	readonly now: number;
}): boolean {
	const { load, answered, now } = input;
	if (!load) return false;
	if (!answered || now - answered.at >= LOW_MEMORY_QUIET_MS) return true;
	return load.level === "critical" && answered.level === "warning";
}

export type MemoryPart = {
	readonly id: "other" | "agents" | "servers" | "chat";
	readonly label: string;
	readonly bytes: number;
	readonly about?: true;
};

/** The bar's parts, left to right; a part with nothing in it is left out. */
export function memoryParts(load: MemoryLoad): readonly MemoryPart[] {
	const { count, bytes } = load.agents;
	const parts: MemoryPart[] = [
		{
			id: "other",
			label: "Apps",
			bytes: Math.max(0, load.usedBytes - bytes - load.servers.bytes),
		},
		{
			id: "agents",
			label: count === 1 ? "1 agent" : `${count} agents`,
			bytes: count ? bytes : 0,
		},
		{ id: "servers", label: "Dev servers", bytes: load.servers.bytes },
		{
			id: "chat",
			label: "This chat",
			bytes: count ? bytes / count : AGENT_BYTES,
			about: true,
		},
	];
	return parts.filter((part) => part.bytes >= MB);
}

export function memorySize(bytes: number): string {
	const mb = bytes / MB;
	return mb < 1000
		? `${Math.max(10, Math.round(mb / 10) * 10)} MB`
		: `${(mb / 1024).toFixed(1).replace(/\.0$/, "")} GB`;
}
