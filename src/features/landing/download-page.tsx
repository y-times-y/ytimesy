import { Download, Smartphone } from "lucide-react";
import { AppPreview } from "./app-preview";
import {
	ANDROID_DOWNLOAD_PATH,
	DESKTOP_INTEL_MAC_DOWNLOAD_PATH,
	DESKTOP_MAC_DOWNLOAD_PATH,
	DESKTOP_RELEASES_URL,
} from "./desktop-download";
import { LandingHeader, SiteFooter } from "./landing-page";
import "./landing-page.css";

const STEPS = [
	"Open the .dmg and drag ytimesy to Applications.",
	"Open ytimesy and sign in.",
	"Pick a folder and start a chat.",
] as const;

/**
 * The desktop app's download page. A browser cannot tell an Intel Mac from
 * Apple silicon, so it offers Apple silicon and, beside it, Intel Mac.
 */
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
							href={DESKTOP_MAC_DOWNLOAD_PATH}
						>
							<Download size={16} aria-hidden="true" />
							Download for Mac
						</a>
						<a
							className="landing-button landing-button-large landing-button-ghost"
							href={DESKTOP_INTEL_MAC_DOWNLOAD_PATH}
						>
							Intel Mac
						</a>
					</div>
					<p className="landing-download-meta">
						Apple silicon (M1 or newer) ·{" "}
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
					<div className="landing-actions">
						<a
							className="landing-button landing-button-large landing-button-ghost"
							href={ANDROID_DOWNLOAD_PATH}
						>
							<Smartphone size={16} aria-hidden="true" />
							Download for Android
						</a>
					</div>
					<p className="landing-download-meta">
						Open this page on your phone. Android asks once to allow installs
						from your browser. iPhone is coming.
					</p>
					<p className="landing-download-meta">
						Windows and Linux are not available yet.
					</p>
				</section>
			</main>
			<SiteFooter />
		</div>
	);
}
