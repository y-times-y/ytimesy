import { type ComponentProps, lazy, Suspense } from "react";
import { useHydrated } from "../app/first-paint";

const Modal = lazy(() =>
	import("./session-import-card").then((module) => ({
		default: module.SessionImportModal,
	})),
);

/**
 * The setup step's "Sessions detected" modal, loaded when first needed and
 * mounted only on the client after the scan found something: the server HTML
 * never has it, so nothing snaps at hydration, and the page's first bundle
 * carries none of it.
 */
export function LazySessionImportModal(props: ComponentProps<typeof Modal>) {
	const hydrated = useHydrated();
	if (!hydrated) return null;
	return (
		<Suspense fallback={null}>
			<Modal {...props} />
		</Suspense>
	);
}
