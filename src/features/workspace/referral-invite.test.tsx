import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
	createServerFn: () => {
		const chain: Record<string, unknown> = {};
		for (const name of ["handler", "validator"]) chain[name] = () => chain;
		return chain;
	},
	useServerFn: (fn: unknown) => fn,
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: vi.fn() }));

import {
	ReferralInviteCard,
	referralOfferText,
	SettingsUseReset,
	UseResetButton,
} from "./referral-invite";

const render = (node: React.ReactNode) =>
	renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			{node}
		</QueryClientProvider>,
	);

describe("Use reset now", () => {
	it("is a plain button in the full-window banner card", () => {
		const html = render(
			<ReferralInviteCard
				title="Your usage window is full"
				message="New work resumes soon."
				link="https://ytimesy.com/?ref=r-k3f9x2qa"
				onDismiss={() => undefined}
				action={<UseResetButton />}
			/>,
		);
		expect(html).toContain("Use reset now");
		expect(html).toContain("referral-use-reset");
		expect(html).not.toMatch(/disabled/);
	});
	it("is enabled in Settings only while a window is full", () => {
		const open = render(<SettingsUseReset enabled />);
		expect(open).toContain("Use reset now");
		expect(open).not.toMatch(/disabled/);
		const closed = render(<SettingsUseReset enabled={false} />);
		expect(closed).toMatch(/disabled/);
		expect(closed).toContain("Available when you reach a usage limit");
	});
	it("says nothing about applying by itself", () => {
		expect(referralOfferText(false)).not.toMatch(/automatic|by itself/i);
	});
});

describe("referral invitation", () => {
	it("offers both a reset until the referrer's rewards are used, then only the friend's", () => {
		expect(referralOfferText(false)).toMatch(
			/you both get a fresh usage window/,
		);
		const capped = referralOfferText(true);
		expect(capped).toMatch(/Friends who join/);
		expect(capped).not.toMatch(/you both|you get/i);
	});
	it("shows the link with copy, Share and Post on X, in the notification card", () => {
		const html = renderToStaticMarkup(
			<ReferralInviteCard
				title="Your usage window is full"
				message="New work resumes soon."
				link="https://ytimesy.com/?ref=r-k3f9x2qa"
				onDismiss={() => undefined}
			/>,
		);
		expect(html).toContain('class="usage-warning-banner referral-invite"');
		expect(html).toContain("ytimesy.com/?ref=r-k3f9x2qa");
		expect(html).toContain('aria-label="Copy link"');
		expect(html).toContain("Share");
		expect(html).toContain("https://x.com/intent/post?text=");
		expect(html).not.toMatch(/data-level|amber|yellow/);
	});
});
