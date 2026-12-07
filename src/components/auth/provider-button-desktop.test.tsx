import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
	signInSocial: vi.fn(),
	click: undefined as undefined | (() => void),
	bridge: null as null | { version: number; signIn?: ReturnType<typeof vi.fn> },
}));
vi.mock("@better-auth-ui/react", () => ({
	useAuth: () => ({
		authClient: {},
		baseURL: "",
		localization: { auth: { continueWith: "Continue with {{provider}}" } },
		navigate: vi.fn(),
		redirectTo: "/",
		socialProviders: ["github", "google"],
		socialSignInMode: "redirect",
	}),
	renderProviderIcon: () => null,
	useFetchOptions: () => ({ fetchOptions: {}, resetFetchOptions: vi.fn() }),
	useSignInSocial: () => ({ mutate: auth.signInSocial, isPending: false }),
	useSignInOAuthPopup: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@tanstack/react-query", () => ({ useIsMutating: () => 0 }));
vi.mock("#/components/ui/button.tsx", () => ({
	Button: (props: { onClick: () => void }) => {
		auth.click = props.onClick;
		return null;
	},
}));
vi.mock("./last-login-method/last-used-badge", () => ({
	LastUsedBadge: () => null,
}));
vi.mock("#/domain/desktop-bridge", () => ({
	desktopBridge: () => auth.bridge,
}));

import { resetDesktopSignIn } from "#/features/auth/desktop-social-sign-in";
import { ProviderButton } from "./provider-button";

beforeEach(() => {
	vi.clearAllMocks();
	auth.bridge = null;
	resetDesktopSignIn();
});

function click(provider: "github" | "google") {
	renderToStaticMarkup(<ProviderButton provider={provider} />);
	auth.click?.();
}

describe("the shared provider buttons", () => {
	it("call the web client on the web", () => {
		click("github");
		expect(auth.signInSocial).toHaveBeenCalledTimes(1);
	});

	it.each(["github", "google"] as const)(
		"hand %s to the desktop bridge, not the web client",
		(provider) => {
			auth.bridge = {
				version: 1,
				signIn: vi.fn(() => new Promise(() => undefined)),
			};
			click(provider);
			expect(auth.bridge.signIn).toHaveBeenCalledWith(provider);
			expect(auth.signInSocial).not.toHaveBeenCalled();
		},
	);
});
