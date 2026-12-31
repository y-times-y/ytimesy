/** A folder's row, or a file's. */
export type FileEntry = {
	readonly name: string;
	/** From the project's root, without a slash at either end. */
	readonly path: string;
	readonly folder: boolean;
};

const byName = (a: FileEntry, b: FileEntry) =>
	Number(b.folder) - Number(a.folder) ||
	a.name.localeCompare(b.name, undefined, { numeric: true });

/** What a folder holds, folders first; "" is the root. A folder that only holds another shows as both. */
export function folderEntries(
	paths: readonly string[],
	folder: string,
): FileEntry[] {
	const start = folder ? `${folder}/` : "";
	const inside = paths.filter((path) => path.startsWith(start));
	const entries = new Map<string, FileEntry>();
	for (const path of inside) {
		const [first = "", ...rest] = path.slice(start.length).split("/");
		if (first && !entries.has(first))
			entries.set(first, {
				name: first,
				path: `${start}${first}`,
				folder: rest.length > 0,
			});
	}
	return [...entries.values()]
		.map((entry) => {
			if (!entry.folder) return entry;
			const [only, ...others] = folderEntries(inside, entry.path);
			return only?.folder && !others.length
				? { ...only, name: `${entry.name}/${only.name}` }
				: entry;
		})
		.sort(byName);
}

const MOST_FOUND = 80;

/** Files whose path has every word typed; those named so come first. */
export function findFiles(
	paths: readonly string[],
	query: string,
): FileEntry[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
	const rank = (path: string) =>
		words.every((word) => nameOf(path).toLowerCase().includes(word)) ? 0 : 1;
	return paths
		.filter((path) => {
			const low = path.toLowerCase();
			return words.every((word) => low.includes(word));
		})
		.sort((a, b) => rank(a) - rank(b) || a.length - b.length)
		.slice(0, MOST_FOUND)
		.map((path) => ({ name: nameOf(path), path, folder: false }));
}
