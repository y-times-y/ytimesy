import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("#/components/auth/auth", () => ({
	Auth: ({ view }: { view: string }) => <div data-view={view}>the card</div>,
}));
vi.mock("./auth-forms", () => ({
	AuthForms: ({ children }: { children: unknown }) => children,
}));
vi.mock("./onboarding-shell", () => ({
	OnboardingShell: ({ children }: { children: unknown }) => (
		<main className="onboarding-shell">{children as never}</main>
	),
}));

import { DesktopWelcome, loadSignInScreen } from "./desktop-welcome";
import { SignInScreen } from "./sign-in-screen";

describe("the desktop signed-out screen", () => {
	it("is the web's sign-in card, not a second design", async () => {
		await loadSignInScreen();
		const web = renderToStaticMarkup(<SignInScreen />);
		expect(renderToStaticMarkup(<DesktopWelcome />)).toBe(web);
		expect(web).toContain('data-view="signIn"');
	});
});
