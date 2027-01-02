import { Globe } from "lucide-react";
import { AppPreview } from "./app-preview";
import {
	ANDROID_DOWNLOAD_PATH,
	DESKTOP_INTEL_MAC_DOWNLOAD_PATH,
	DESKTOP_MAC_DOWNLOAD_PATH,
	DESKTOP_RELEASES_URL,
	IOS_DOWNLOAD_PATH,
} from "./desktop-download";
import { AndroidMark, AppleMark } from "./hero-download-buttons";
import { LandingHeader, SiteFooter } from "./landing-page";
import { SignUp } from "./sign-up-link";
import "./landing-page.css";

const MAC_STEPS = [
	"Open the .dmg and drag ytimesy to Applications.",
	"Open ytimesy and sign in.",
	"Pick a folder and start a chat.",
] as const;

const ANDROID_STEPS = [
	"Tap Download for Android, then open the file.",
	"If Android asks, allow installs from your browser.",
	"Open ytimesy and sign in.",
] as const;

const IOS_STEPS = [
	"Tap Get it on iPhone and install TestFlight, Apple's app.",
	"Come back and tap Install.",
	"Open ytimesy and sign in.",
] as const;

function Steps({
	steps,
	className,
}: {
	steps: readonly string[];
	className: string;
}) {
	return (
		<ol className={`landing-download-steps ${className}`}>
			{steps.map((step, index) => (
				<li key={step}>
					<span aria-hidden="true">{index + 1}</span>
					{step}
				</li>
			))}
		</ol>
	);
}

/**
 * Every app's download page, led by the one for this visitor's device
 * (visitor-system.ts). A browser cannot tell an Intel Mac from Apple silicon,
 * so a Mac gets Apple silicon and, beside it, Intel Mac.
 */
export function DownloadPage() {
	return (
		<div className="landing">
			<LandingHeader />
			<main>
				<section className="landing-hero" aria-labelledby="download-title">
					<h1 id="download-title">Download ytimesy</h1>
					<p className="landing-dim landing-download-lead">
						Your agents on your computer, in the cloud and on your phone, with
						your own Claude Code, ChatGPT or API key.
					</p>
					<div className="landing-actions">
						<a
							className="landing-button landing-button-large landing-for-android"
							href={ANDROID_DOWNLOAD_PATH}
						>
							<AndroidMark />
							Download for Android
						</a>
						<a
							className="landing-button landing-button-large landing-for-ios"
							href={IOS_DOWNLOAD_PATH}
						>
							<AppleMark />
							Get it on iPhone
						</a>
						<SignUp
							className="landing-button landing-button-large landing-for-web"
							icon={<Globe size={18} aria-hidden="true" />}
							label="Open the web app"
						/>
						<a
							className="landing-button landing-button-large landing-for-mac"
							href={DESKTOP_MAC_DOWNLOAD_PATH}
						>
							<AppleMark />
							Download for Mac
						</a>
						<a
							className="landing-button landing-button-large landing-button-ghost landing-also-mac"
							href={DESKTOP_MAC_DOWNLOAD_PATH}
						>
							<AppleMark />
							Mac
						</a>
						<a
							className="landing-button landing-button-large landing-button-ghost"
							href={DESKTOP_INTEL_MAC_DOWNLOAD_PATH}
						>
							<AppleMark />
							Intel Mac
						</a>
						<a
							className="landing-button landing-button-large landing-button-ghost landing-also-android"
							href={ANDROID_DOWNLOAD_PATH}
						>
							<AndroidMark />
							Android
						</a>
						<a
							className="landing-button landing-button-large landing-button-ghost landing-also-ios"
							href={IOS_DOWNLOAD_PATH}
						>
							<AppleMark />
							iPhone
						</a>
					</div>
					<p className="landing-download-meta">
						Mac: Apple silicon (M1 or newer) ·{" "}
						<a href={DESKTOP_RELEASES_URL} target="_blank" rel="noreferrer">
							All versions
						</a>
					</p>
					<Steps steps={MAC_STEPS} className="landing-for-mac" />
					<Steps steps={ANDROID_STEPS} className="landing-for-android" />
					<Steps steps={IOS_STEPS} className="landing-for-ios" />
					<div className="landing-shot-frame">
						<AppPreview />
					</div>
					<p className="landing-download-meta">
						On Windows and Linux, use the web app.
					</p>
				</section>
			</main>
			<SiteFooter />
		</div>
	);
}
