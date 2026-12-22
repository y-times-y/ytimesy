/**
 * The files of every look, read from mod-looks/ at build time. Each look is
 * fetched only when it is shown or picked: the art is too large for a page's
 * own code.
 */
const FILES = import.meta.glob<string>("/mod-looks/*/*", {
	query: "?raw",
	import: "default",
});

/** One look's files by name, as the mods folder holds them. */
export async function lookFiles(id: string): Promise<Record<string, string>> {
	const start = `/mod-looks/${id}/`;
	return Object.fromEntries(
		await Promise.all(
			Object.entries(FILES)
				.filter(([path]) => path.startsWith(start))
				.map(
					async ([path, load]) =>
						[path.slice(start.length), await load()] as const,
				),
		),
	);
}
