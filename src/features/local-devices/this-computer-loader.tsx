import { lazy, Suspense, useEffect, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";

const ThisComputer = lazy(() =>
	import("./this-computer").then((module) => ({
		default: module.ThisComputer,
	})),
);

/**
 * Mounts the desktop app's automatic pairing (this-computer.tsx) only inside
 * the desktop app, after mount: web visitors never download it, and it renders
 * nothing, so no first paint depends on it.
 */
export function ThisComputerLoader() {
	const [desktop, setDesktop] = useState(false);
	useEffect(() => setDesktop(desktopBridge() !== null), []);
	if (!desktop) return null;
	return (
		<Suspense fallback={null}>
			<ThisComputer />
		</Suspense>
	);
}
