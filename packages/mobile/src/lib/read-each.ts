/** Lists that come within this show together, so their rows do not jump. */
const TOGETHER_MS = 1_500;

/**
 * Reads one thing for every project. One slow project does not hide the
 * others: what has come by then is shown, the rest as it arrives. Throws only
 * when none could be read.
 */
export async function readEach<Item extends { readonly id: string }, T>(
	items: readonly Item[],
	read: (item: Item) => Promise<T>,
	show: (read: Readonly<Record<string, T>>) => void,
) {
	const have: Record<string, T> = {};
	let waited = false;
	const showSome = () => {
		if (Object.keys(have).length) show({ ...have });
	};
	const timer = setTimeout(() => {
		waited = true;
		showSome();
	}, TOGETHER_MS);
	const all = await Promise.allSettled(
		items.map(async (item) => {
			have[item.id] = await read(item);
			if (waited) showSome();
		}),
	);
	clearTimeout(timer);
	const failed = all.find((one) => one.status === "rejected");
	if (failed && !Object.keys(have).length) throw failed.reason;
	if (!waited) show(have);
}
