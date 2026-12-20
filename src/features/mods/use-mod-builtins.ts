import { useEffect, useState } from "react";
import { loadModBuiltins, needsModBuiltins } from "#/domain/mod-builtins";

/**
 * Whether the app's built-in files a page names are ready to inline
 * (mod-builtins.ts). A page that names none is ready at once; the frame
 * waits for the rest, so its script never runs without them.
 */
export function useModBuiltins(html: string) {
	const [, setLoadedAt] = useState(0);
	const needed = needsModBuiltins(html);
	useEffect(() => {
		if (!needed) return;
		let cancelled = false;
		void loadModBuiltins(html)
			.catch(() => undefined)
			.then(() => {
				if (!cancelled) setLoadedAt((value) => value + 1);
			});
		return () => {
			cancelled = true;
		};
	}, [needed, html]);
	return !needed;
}
