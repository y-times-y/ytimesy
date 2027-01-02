import { ANDROID_BUILD, androidApkUrl } from "#/domain/android-release";
import { LandingHeader, SiteFooter } from "./landing-page";
import "./landing-page.css";

/**
 * ytimesy.com/download/android. The app comes from us, not a store, so Android
 * asks for permission on the way; this shows each screen. Installed apps open
 * this page for an update too, so its button must always give the newest file.
 */
export function AndroidInstallPage() {
	return (
		<div className="landing">
			<LandingHeader />
			<main>
				<section
					className="landing-hero landing-install-page"
					aria-labelledby="android-title"
				>
					<h1 id="android-title">ytimesy for Android</h1>
					<ol className="landing-install">
						<li>
							<span aria-hidden="true">1</span>
							<div>
								<strong>Download</strong>
								<p>If Chrome warns, tap Download anyway.</p>
							</div>
							<a className="landing-button" href={androidApkUrl(ANDROID_BUILD)}>
								Download
							</a>
							<Picture of={1} shows="Chrome's question: tap Download anyway" />
						</li>
						<li>
							<span aria-hidden="true">2</span>
							<div>
								<strong>Install</strong>
								<p>
									Open the file, allow your browser, then tap Install. If Google
									offers a scan, let it run.
								</p>
							</div>
							<Picture
								of={2}
								shows="Android's setting: turn on Allow from this source"
							/>
						</li>
						<li>
							<span aria-hidden="true">3</span>
							<div>
								<strong>Sign in</strong>
								<p>With GitHub, Google or email.</p>
							</div>
							<Picture of={3} shows="ytimesy's sign-in screen" />
						</li>
					</ol>
					<p className="landing-download-meta landing-also-android">
						On your Android phone, open ytimesy.com/download/android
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
			src={`/landing/android-step-${of}.webp`}
			width={707}
		/>
	);
}
