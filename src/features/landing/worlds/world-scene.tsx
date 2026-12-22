import { useEffect, useRef, useState } from "react";
import type { World } from "./worlds";

/**
 * A look's live scene behind a section. It is loaded when the section comes
 * near and taken away again when it is far, so the page never runs more than
 * the one or two a visitor can see. Until then the section's own colour shows.
 */
export function WorldScene({ id }: { id: World["id"] }) {
	const box = useRef<HTMLDivElement>(null);
	const [near, setNear] = useState(false);
	const [scene, setScene] = useState<string | null>(null);
	useEffect(() => {
		if (!box.current) return;
		const watch = new IntersectionObserver(
			([entry]) => setNear(entry?.isIntersecting ?? false),
			{ rootMargin: "300px 0px" },
		);
		watch.observe(box.current);
		return () => watch.disconnect();
	}, []);
	useEffect(() => {
		if (!near || scene) return;
		let here = true;
		void Promise.all([
			import("#/features/mods/look-files"),
			import("./scene-document"),
		])
			.then(async ([{ lookFiles }, { sceneDocument }]) => {
				const page = sceneDocument(await lookFiles(id));
				if (here) setScene(page);
			})
			.catch(() => undefined);
		return () => {
			here = false;
		};
	}, [near, scene, id]);
	return (
		<div ref={box} className="world-scene" aria-hidden="true">
			{near && scene ? (
				<iframe
					title="Moving picture"
					tabIndex={-1}
					sandbox="allow-scripts"
					srcDoc={scene}
				/>
			) : null}
		</div>
	);
}
