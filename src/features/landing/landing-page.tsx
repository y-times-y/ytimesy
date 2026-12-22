import { Link } from "@tanstack/react-router";
import {
	ArrowUpRight,
	BookmarkPlus,
	Camera,
	Check,
	CornerDownRight,
	X,
} from "lucide-react";
import type { ReactNode } from "react";
import { Wordmark } from "#/components/brand/wordmark";
import { YtimesyBrand } from "#/features/auth/onboarding-shell";
import { GithubMark } from "#/features/workspace/github-mark";
import { DISCORD_URL } from "./community-links";
import { DiscordMark } from "./discord-mark";
import { AppleMark, HeroDownloadButtons } from "./hero-download-buttons";
import { BENCH_COLUMNS, BENCHMARK, HARNESS_POST_PATH } from "./landing-facts";
import { LANDING_HERO_END } from "./landing-first-paint";
import "./landing-page.css";
import { PREVIEW } from "./preview/preview.gen";
import { LiveHero } from "./worlds/live-hero";
import { Reasons } from "./worlds/reasons";
import { WorldScene } from "./worlds/world-scene";
import "./preview/preview-styles.gen";

/** The auth route's optional search parameters, all unset. */
const NO_SEARCH = { error: undefined, redirectTo: undefined };

function SignUp({ className, label }: { className: string; label: string }) {
	return (
		<Link
			to="/auth/$path"
			params={{ path: "sign-up" }}
			search={NO_SEARCH}
			className={className}
		>
			{label}
		</Link>
	);
}

/**
 * The site's top bar: the landing page, 404 and evidence page. Download is
 * the one filled button, with the web app as a plain link beside it; a
 * signed-in viewer gets a way into the app instead. On a phone the web app
 * link is the button and Download leaves the bar (landing-page.css): the app
 * is for a Mac.
 */
export function LandingHeader({ signedIn = false }: { signedIn?: boolean }) {
	return (
		<header className="landing-header">
			<div className="landing-header-inner">
				<YtimesyBrand />
				<nav className="landing-nav" aria-label="Resources and account">
					<a
						className="landing-github-link"
						href="https://github.com/y-times-y/ytimesy"
						target="_blank"
						rel="noreferrer"
						aria-label="ytimesy on GitHub (open source)"
						title="ytimesy on GitHub (open source)"
					>
						<GithubMark size={18} />
						<span>GitHub</span>
					</a>
					<a
						className="landing-github-link landing-discord-link"
						href={DISCORD_URL}
						target="_blank"
						rel="noreferrer"
						aria-label="Join the ytimesy Discord"
						title="Join the ytimesy Discord"
					>
						<DiscordMark size={18} />
						<span>Discord</span>
					</a>
					{signedIn ? (
						<>
							<Link className="landing-download-link" to="/download">
								Download
							</Link>
							<a className="landing-button" href="/">
								Open ytimesy
							</a>
						</>
					) : (
						<>
							<Link
								className="landing-web-link"
								to="/auth/$path"
								params={{ path: "sign-in" }}
								search={NO_SEARCH}
							>
								Web app
							</Link>
							<Link
								className="landing-button landing-header-download"
								to="/download"
							>
								<AppleMark size={14} />
								Download
							</Link>
						</>
					)}
				</nav>
			</div>
		</header>
	);
}

/** Any unknown address: the site's own header and footer around a short 404. */
export function NotFoundPage() {
	return (
		<div className="landing">
			<LandingHeader />
			<main>
				<section className="landing-404" aria-labelledby="not-found-title">
					<p className="landing-404-code" aria-hidden="true">
						404
					</p>
					<h1 id="not-found-title">This page doesn't exist</h1>
					<p className="landing-dim">
						It may have moved, or the link is wrong.
					</p>
					<div className="landing-404-actions">
						<a className="landing-button landing-button-large" href="/">
							Go to ytimesy
						</a>
						<Link className="landing-404-secondary" to="/blog">
							Read the blog
						</Link>
					</div>
				</section>
			</main>
			<SiteFooter />
		</div>
	);
}

export function LandingPage() {
	return (
		<div className="landing">
			<LandingHeader />
			<main>
				<div className="landing-stage">
					<section className="landing-hero" aria-labelledby="landing-title">
						<h1 id="landing-title" className="landing-title">
							AI Software Engineer in the Cloud
						</h1>
						<div className="landing-actions">
							<HeroDownloadButtons />
						</div>
						<div className="landing-shot-frame">
							<AppPreview />
						</div>
						{/* The first paint waits until the page is parsed up to here. */}
						<span id={LANDING_HERO_END} hidden />
					</section>
					<LiveHero />
				</div>
				<Reasons />
				<Features />
				<Benchmark />
				<div className="landing-close-world">
					<WorldScene id="golden-plain" />
					<section className="landing-close" aria-labelledby="landing-close">
						<h2 id="landing-close">What will you turn it into?</h2>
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

/**
 * The app as it is today: the product's own components rendered with demo
 * data by `pnpm previews` (preview/preview-demo.tsx). Plain markup with no
 * app script on this page; inert, so none of it takes focus or clicks.
 */
export function AppPreview() {
	return (
		<div
			className="landing-preview"
			role="img"
			aria-label="The ytimesy app: the Super agent in the left sidebar above the Threads list grouped into Needs you, Working and Recently finished, the Super agent's chat, and an Overview of what needs you."
			inert
			// biome-ignore lint/security/noDangerouslySetInnerHtml: markup generated from our own components by pnpm previews, never user input
			dangerouslySetInnerHTML={{ __html: PREVIEW["super-agent"] }}
		/>
	);
}

/** The benchmark in one row, a tie said as a tie; the post has the whole table. */
function Benchmark() {
	return (
		<section className="proof" aria-labelledby="landing-bench-title">
			<h2 id="landing-bench-title">
				Our own agent, level with Codex.
				<br />
				<span className="landing-dim">Same model, Terminal-Bench 4.0.</span>
			</h2>
			<dl>
				{BENCH_COLUMNS.map((run) => (
					<div key={run.job}>
						<dt>
							{run.agent} {run.effort}
						</dt>
						<dd>
							{run.score.toFixed(1)}%
							<small>${run.cost.toFixed(2)} per attempt</small>
						</dd>
					</div>
				))}
			</dl>
			<p className="proof-note">
				{BENCHMARK.setup}. The score differences are within noise.{" "}
				<a href={HARNESS_POST_PATH}>All the numbers</a>
			</p>
		</section>
	);
}

function Tile({
	title,
	className,
	children,
}: {
	title: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<li className={`tile ${className ?? ""}`}>
			<div className="tile-visual" aria-hidden="true">
				{children}
			</div>
			<h3>{title}</h3>
		</li>
	);
}

/** A real run: our own front page, tested and recorded in Chrome (public/landing). */
const RUN_STEPS = [
	"Open the front page",
	"Scroll to the benchmark",
	"Open Sign in",
	"Screenshot each step",
];
const EVIDENCE_SHOTS = ["1-front", "2-benchmark", "3-signin"];

const MEMORIES = [
	"Use pnpm, not npm",
	"Every API route checks the session first",
	"Keep commits small, one change each",
];

function Features() {
	return (
		<section className="landing-features" aria-labelledby="landing-features">
			<h2 id="landing-features">Proof, not promises.</h2>
			<ul className="tiles">
				<Tile title="Tests in a real browser" className="tile-wide">
					<div className="tv-run">
						<div className="tv-run-video">
							<p className="tv-browser-bar">
								<span />
								<span />
								<span />
								<span className="tv-url">localhost:8793</span>
								<span className="tv-rec">
									<span />
									REC
								</span>
							</p>
							<video
								src="/landing/run.mp4"
								poster="/landing/poster.jpg"
								autoPlay
								muted
								loop
								playsInline
								preload="metadata"
							/>
						</div>
						<ol className="tv-run-steps">
							{RUN_STEPS.map((step) => (
								<li key={step}>
									<Check size={13} strokeWidth={2.6} />
									{step}
								</li>
							))}
						</ol>
					</div>
				</Tile>
				<Tile title="Fixes failing checks on its own">
					<div className="tv-checks">
						<p data-state="failed">
							<X size={13} strokeWidth={2.6} />
							test
							<span>failed</span>
						</p>
						<p className="tv-wake">
							<CornerDownRight size={13} />
							Picked up by the chat
						</p>
						<p data-state="passed">
							<Check size={13} strokeWidth={2.6} />
							test
							<span>passed</span>
						</p>
					</div>
				</Tile>
				<Tile title="Remembers how you work">
					<div className="tv-memory">
						<p className="tv-memory-head">
							<BookmarkPlus size={14} strokeWidth={1.5} />
							Saved 3 memories
						</p>
						{MEMORIES.map((line) => (
							<p key={line} className="tv-memory-line">
								<span>{line}</span>
								<span className="tv-memory-meta">
									MEMORY.md
									<span>Undo</span>
								</span>
							</p>
						))}
					</div>
				</Tile>
				<Tile title="Screenshots and video in your PR" className="tile-wide">
					<section className="evidence-card" data-status="captured">
						<header className="evidence-header">
							<Camera size={14} />
							<strong>Evidence for web#131</strong>
							<span className="evidence-status" data-status="captured">
								Captured
							</span>
						</header>
						<div className="evidence-body">
							<p className="evidence-note">
								3 screenshots, 9 s screen recording
							</p>
							<ul className="evidence-thumbnails">
								{EVIDENCE_SHOTS.map((shot) => (
									<li key={shot}>
										<img src={`/landing/${shot}.webp`} alt="" loading="lazy" />
									</li>
								))}
							</ul>
						</div>
					</section>
				</Tile>
			</ul>
		</section>
	);
}

export function SiteFooter() {
	return (
		<footer className="landing-footer">
			<span role="img" aria-label="Y times Y">
				<Wordmark size={18} />
			</span>
			<nav aria-label="Resources, legal and support">
				<a
					className="landing-harness-link"
					href="https://github.com/y-times-y/ytimesy"
					target="_blank"
					rel="noreferrer"
				>
					<GithubMark size={15} />
					Open source
					<ArrowUpRight size={13} aria-hidden="true" />
				</a>
				<a
					className="landing-harness-link"
					href={DISCORD_URL}
					target="_blank"
					rel="noreferrer"
				>
					<DiscordMark size={15} />
					Discord
					<ArrowUpRight size={13} aria-hidden="true" />
				</a>
				<Link to="/blog">Blog</Link>
				<Link to="/terms">Terms</Link>
				<Link to="/privacy">Privacy</Link>
				<Link to="/privacy" hash="choices">
					Cookie settings
				</Link>
				<a href="mailto:support@ytimesy.com">support@ytimesy.com</a>
			</nav>
		</footer>
	);
}
