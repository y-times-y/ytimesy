import { IOS_APP_URL, TESTFLIGHT_URL } from "#/domain/ios-release";
import { LandingHeader, SiteFooter } from "./landing-page";
import "./landing-page.css";

/**
 * ytimesy.com/download/ios. Apple installs early apps through its TestFlight
 * app, which has to be there first: without it, Apple's own page answers the
 * second button with an error. Both links here are pages, so neither can.
 */
export function IphoneInstallPage() {
	return (
		<div className="landing">
			<LandingHeader />
			<main>
				<section
					className="landing-hero landing-install-page"
					aria-labelledby="iphone-title"
				>
					<h1 id="iphone-title">ytimesy for iPhone and iPad</h1>
					<ol className="landing-install">
						<li>
							<span aria-hidden="true">1</span>
							<div>
								<strong>Get TestFlight</strong>
								<p>Apple's free app for early versions.</p>
							</div>
							<a
								className="landing-button landing-button-ghost"
								href={TESTFLIGHT_URL}
							>
								App Store
							</a>
							<Picture of={1} shows="TestFlight in the App Store: tap Get" />
						</li>
						<li>
							<span aria-hidden="true">2</span>
							<div>
								<strong>Install ytimesy</strong>
								<p>Come back here, then tap Accept and Install.</p>
							</div>
							<a className="landing-button" href={IOS_APP_URL}>
								Install
							</a>
							<Picture of={2} shows="ytimesy in TestFlight: tap Accept" />
						</li>
						<li>
							<span aria-hidden="true">3</span>
							<div>
								<strong>Sign in</strong>
								<p>With Apple, GitHub, Google or email.</p>
							</div>
							<Picture of={3} shows="ytimesy's sign-in screen" />
						</li>
					</ol>
					<p className="landing-download-meta landing-also-ios">
						On your iPhone or iPad, open ytimesy.com/download/ios
					</p>
				</section>
			</main>
			<SiteFooter />
		</div>
	);
}

function Picture({ of, shows }: { of: 1 | 2 | 3; shows: string }) {
	return (
		<img
			alt={shows}
			height={768}
			src={`/landing/iphone-step-${of}.webp`}
			width={707}
		/>
	);
}
