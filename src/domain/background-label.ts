/** A background command's short name: "dev server", "test suite", or its program. */
export function backgroundLabel(command: string) {
	const text = command.replace(/\s+/g, " ").trim();
	// Words about the command, not the command ("Wait for the Mac tests").
	if (
		/^[A-Z][a-z]+ /.test(text) ||
		(/^[a-z]+(?: [\w-]+)+$/i.test(text) &&
			/\b(your|my|our|the|an?)\b/.test(text))
	)
		return /\bdev server\b/i.test(text) ? "dev server" : "command";
	if (
		/\b(dev|serve|start|preview)\b/.test(text) ||
		/\bvite\b(?! build)/.test(text)
	)
		return "dev server";
	if (/\b(test|vitest|jest|pytest)\b/.test(text)) return "test suite";
	if (/\bbuild\b/.test(text)) return "build";
	if (/\b(watch|tsc -w)\b/.test(text)) return "watcher";
	if (/\b(lint|biome|eslint)\b/.test(text)) return "lint";
	const program = text.split(" ")[0]?.split("/").at(-1) ?? "";
	return program || "command";
}
