import { Download } from "lucide-react";
import {
	DESKTOP_MAC_DMG_URL,
	DESKTOP_RELEASE_URL,
	DESKTOP_RELEASES_URL,
	DESKTOP_VERSION,
} from "./desktop-download";
import { AppPreview, LandingHeader, SiteFooter } from "./landing-page";
import "./landing-page.css";

const STEPS = [
	"Open the .dmg and drag ytimesy to Applications.",
	"Open ytimesy and sign in.",
	"Pick a folder and start a chat.",
] as const;

/** The desktop app's download page: one file for Apple silicon and Intel. */
export function DownloadPage() {
	return (
		<div className="landing">
			<LandingHeader />
			<main>
				<section className="landing-hero" aria-labelledby="download-title">
					<h1 id="download-title">ytimesy for Mac</h1>
					<p className="landing-dim landing-download-lead">
						Run chats on your own computer, with your own Claude Code, ChatGPT
						or API key.
					</p>
					<div className="landing-actions">
						<a
							className="landing-button landing-button-large"
							href={DESKTOP_MAC_DMG_URL}
						>
							<Download size={16} aria-hidden="true" />
							Download for Mac
						</a>
						<a
							className="landing-button landing-button-large landing-button-ghost"
							href={DESKTOP_RELEASE_URL}
							target="_blank"
							rel="noreferrer"
						>
							View on GitHub
						</a>
					</div>
					<p className="landing-download-meta">
						Beta {DESKTOP_VERSION} · Apple silicon and Intel ·{" "}
						<a href={DESKTOP_RELEASES_URL} target="_blank" rel="noreferrer">
							All versions
						</a>
					</p>
					<ol className="landing-download-steps">
						{STEPS.map((step, index) => (
							<li key={step}>
								<span aria-hidden="true">{index + 1}</span>
								{step}
							</li>
						))}
					</ol>
					<div className="landing-shot-frame">
						<AppPreview />
					</div>
					<p className="landing-download-meta">
						Windows and Linux are not available yet.
					</p>
				</section>
			</main>
			<SiteFooter />
		</div>
	);
}
