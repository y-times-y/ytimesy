import { Link } from "@tanstack/react-router";
import { AppPreview } from "./app-preview";
import { AppleMark, HeroDownloadButtons } from "./hero-download-buttons";
import { LANDING_HEADLINE } from "./landing-facts";
import { LANDING_HERO_END } from "./landing-first-paint";
import { LandingHeader, SignUp, SiteFooter } from "./landing-page";
import { Reasons } from "./worlds/reasons";

/** The website's front page, loaded only for signed-out visitors (load-front-page.tsx). */
export function LandingPage() {
	return (
		<div className="landing">
			<LandingHeader />
			<main>
				<div className="landing-stage">
					<section className="landing-hero" aria-labelledby="landing-title">
						<h1 id="landing-title" className="landing-title">
							{LANDING_HEADLINE}
						</h1>
						<p className="landing-lead">
							Run a team of agents on your Mac or on our cloud machines, with
							the Claude, ChatGPT or Grok plan you already have.
						</p>
						<div className="landing-actions">
							<HeroDownloadButtons />
						</div>
						<div className="landing-shot-frame">
							<AppPreview />
						</div>
						{/* The first paint waits until the page is parsed up to here. */}
						<span id={LANDING_HERO_END} hidden />
					</section>
				</div>
				<Reasons />
				<div className="landing-close-world">
					<section className="landing-close" aria-labelledby="landing-close">
						<h2 id="landing-close">Give it your first task.</h2>
						<div className="landing-close-actions">
							<Link
								className="landing-button landing-button-large"
								to="/download"
							>
								<AppleMark />
								Download
							</Link>
							<SignUp
								className="landing-close-web"
								label="Or use the web app"
							/>
						</div>
					</section>
				</div>
			</main>
			<SiteFooter />
		</div>
	);
}
