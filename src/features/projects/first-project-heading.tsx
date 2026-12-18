import "./first-project-heading.css";
import { lazy, Suspense } from "react";
import { BrandMark } from "#/components/brand/brand-mark";
import type { Project } from "#/domain/projects";
import { useInDesktopApp } from "../analytics/usage-choice";

const OpenFolderButton = lazy(() =>
	import("./open-folder").then((module) => ({
		default: module.OpenFolderButton,
	})),
);

/**
 * Above the composer until the account has a project: the mark and one line.
 * The composer's repository pill below it is the action; in the desktop app a
 * second one opens a folder on this computer (no GitHub needed). Which line
 * shows is CSS on <html data-desktop> (set before the first paint), so the
 * server's render and the first client render agree.
 */
export function FirstProjectHeading({
	projects = [],
	onOpenedFolder,
}: {
	readonly projects?: readonly Project[];
	readonly onOpenedFolder?: (project: Project) => void;
}) {
	const desktop = useInDesktopApp();
	return (
		<div className="first-project-heading">
			<span className="first-project-mark">
				<BrandMark size={22} />
			</span>
			<h2 className="first-project-web">Pick a repository to start</h2>
			<h2 className="first-project-desktop">
				Open a folder or pick a repository
			</h2>
			<div className="open-folder-slot">
				{desktop && onOpenedFolder ? (
					<Suspense fallback={null}>
						<OpenFolderButton
							className="open-folder-hero"
							projects={projects}
							onOpened={onOpenedFolder}
						/>
					</Suspense>
				) : null}
			</div>
		</div>
	);
}
