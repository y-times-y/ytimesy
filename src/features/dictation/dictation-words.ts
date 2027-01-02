/** The recognizer keeps this many phrases of a list. */
const MAX_WORDS = 32;
const CODING_WORDS = [
	"Claude Code",
	"Codex",
	"pnpm",
	"npm",
	"worktree",
	"GitHub",
	"pull request",
	"TypeScript",
	"JavaScript",
	"Postgres",
	"Cloudflare Worker",
	"useState",
	"useEffect",
	"package.json",
	"Vercel",
	"Sentry",
	"Zod",
	"Tailwind",
	"Next.js",
	"API",
	"rebase",
	"dev server",
	"ytimesy",
];

/** This project's own names first, then the words coders say most. */
export function dictationWords(projectNames: readonly string[]): string {
	const names = projectNames.map((name) => name.trim()).filter(Boolean);
	return [...new Set([...names, ...CODING_WORDS])]
		.slice(0, MAX_WORDS)
		.join(", ");
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Writes the list's names the way the list does: "claude code" is Claude Code. */
export function withNamesSpelled(text: string, words: string): string {
	const names = words.split(", ").filter((word) => /[A-Z]/.test(word));
	return names.reduce(
		(spelled, name) =>
			spelled.replace(
				new RegExp(`(?<![\\w.-])${escaped(name)}(?![\\w-])`, "gi"),
				() => name,
			),
		text,
	);
}
