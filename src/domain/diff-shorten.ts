/** A line longer than this (an embedded font, minified code) is cut in a diff. */
const LINE_CHARS = 500;
const CUT = /… \(\d+ more characters\)$/;
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function shortLine(line: string) {
	// One more for the +, - or space in front.
	let end = LINE_CHARS + 1;
	if (line.length <= end || !/^[-+ ]/.test(line)) return line;
	// Not between the two halves of an emoji.
	const last = line.charCodeAt(end - 1);
	if (last >= 0xd800 && last <= 0xdbff) end -= 1;
	return `${line.slice(0, end)}… (${line.length - end} more characters)`;
}

/**
 * One file's patch made small enough to show: very long lines are cut, then
 * whole lines are dropped from the end until it fits `maxChars`. The result is
 * still a valid patch: the last hunk's header counts the lines it kept, so line
 * numbers stay right. A patch that needs neither comes back unchanged.
 */
export function shortenPatch(patch: string, maxChars: number): string {
	const lines = patch.split("\n").map(shortLine);
	const total = lines.reduce((sum, line) => sum + line.length + 1, -1);
	// Dropping lines rewrites a header, which may then be a little longer.
	const limit = total <= maxChars ? total : maxChars - 4;
	const kept: string[] = [];
	let used = -1;
	let header: { at: number; match: RegExpExecArray } | null = null;
	let left = { old: 0, new: 0 };
	let seen = { old: 0, new: 0 };
	for (const line of lines) {
		used += line.length + 1;
		if (used > limit) {
			kept.push("");
			break;
		}
		const inside = left.old > 0 || left.new > 0;
		const match = inside ? null : HUNK.exec(line);
		if (match) {
			header = { at: kept.length, match };
			left = { old: Number(match[2] ?? 1), new: Number(match[4] ?? 1) };
			seen = { old: 0, new: 0 };
		} else if (inside && /^[-+ ]/.test(line)) {
			for (const side of ["old", "new"] as const)
				if (line[0] !== (side === "old" ? "+" : "-")) {
					seen[side]++;
					left[side]--;
				}
		}
		kept.push(line);
	}
	if (used > limit && !header) return "";
	// The last hunk ends early: dropped above, or its last blank line was trimmed.
	if (header && (left.old > 0 || left.new > 0)) {
		const { at, match } = header;
		if (seen.old + seen.new === 0)
			return kept.slice(0, at).concat("").join("\n");
		kept[at] =
			`@@ -${match[1]},${seen.old} +${match[3]},${seen.new} @@${match[5]}`;
	}
	return kept.join("\n");
}

/**
 * Takes a secret out of a shortened patch. Where a long line was cut through
 * the secret, the start of it that is still there goes too.
 */
export function redactShortened(patch: string, secret: string): string {
	const whole = patch.split(secret).join("[REDACTED]");
	if (!whole.includes("… (")) return whole;
	return whole
		.split("\n")
		.map((line) => {
			const cut = CUT.exec(line);
			if (!cut) return line;
			const shown = line.slice(0, cut.index);
			for (let length = secret.length - 1; length > 0; length--)
				if (shown.endsWith(secret.slice(0, length)))
					return `${shown.slice(0, -length)}[REDACTED]${cut[0]}`;
			return line;
		})
		.join("\n");
}
