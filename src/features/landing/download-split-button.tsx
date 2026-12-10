import { Link } from "@tanstack/react-router";
import { ChevronDown } from "lucide-react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import { GithubMark } from "../workspace/github-mark";
import { GITHUB_URL } from "./community-links";
import { DESKTOP_RELEASE_URL, DESKTOP_RELEASES_URL } from "./desktop-download";

/** The Apple mark (a brand glyph, the same one the README's badge draws). */
function AppleMark({ size = 18 }: { size?: number }) {
	return (
		<svg
			aria-hidden="true"
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="currentColor"
		>
			<path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
		</svg>
	);
}

/**
 * The hero's two buttons: Download (the main part opens the download page,
 * the chevron lists the release notes and all releases) and View on GitHub.
 * Nothing here depends on the visitor's system, so the first paint is final.
 */
export function HeroDownloadButtons() {
	return (
		<>
			<div className="landing-split">
				<Link className="landing-split-main" to="/download">
					<AppleMark />
					Download
				</Link>
				<Popover>
					<PopoverTrigger
						className="landing-split-chevron"
						aria-label="More download options"
					>
						<ChevronDown size={16} aria-hidden="true" />
					</PopoverTrigger>
					<PopoverContent
						align="end"
						sideOffset={8}
						className="landing-split-menu"
					>
						<p className="landing-split-note">
							For Mac. Windows and Linux are not available yet.
						</p>
						<a href={DESKTOP_RELEASE_URL} rel="noreferrer">
							Release notes
						</a>
						<a href={DESKTOP_RELEASES_URL} rel="noreferrer">
							All releases
						</a>
					</PopoverContent>
				</Popover>
			</div>
			<a
				className="landing-button landing-button-large landing-button-ghost"
				href={GITHUB_URL}
				rel="noreferrer"
			>
				<GithubMark size={18} />
				View on GitHub
			</a>
		</>
	);
}
