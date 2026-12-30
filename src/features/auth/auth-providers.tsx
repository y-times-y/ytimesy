import { useRouterState } from "@tanstack/react-router";
import { ThemeProvider } from "next-themes";
import { type ReactNode, useLayoutEffect } from "react";
import { Toaster } from "#/components/ui/sonner";
import { TooltipProvider } from "#/components/ui/tooltip";
import { sanitizedReturnToUrl } from "#/domain/return-to";

/**
 * What every page sits in. The sign-in forms' own provider is not here
 * (auth-forms.tsx): signed-in people never download it.
 */
export function AuthProviders({ children }: { children: ReactNode }) {
	useNoUnsafeReturnTo(useRouterState({ select: (s) => s.location.href }));
	return (
		<ThemeProvider
			attribute="class"
			defaultTheme="dark"
			forcedTheme="dark"
			enableSystem={false}
			disableTransitionOnChange
		>
			<TooltipProvider>
				{children}
				<Toaster />
			</TooltipProvider>
		</ThemeProvider>
	);
}

const useClientLayoutEffect =
	typeof window === "undefined" ? () => undefined : useLayoutEffect;

/**
 * The auth UI reads `redirectTo` straight from the address bar when it
 * redirects after sign-in, so an unsafe value is replaced before anyone can
 * act on the page.
 */
function useNoUnsafeReturnTo(href: string) {
	useClientLayoutEffect(() => {
		void href;
		const { pathname, search, hash } = window.location;
		const safe = sanitizedReturnToUrl(pathname, search, hash);
		if (safe !== null)
			window.history.replaceState(window.history.state, "", safe);
	}, [href]);
}
