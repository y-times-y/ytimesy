import type { ErrorInfo } from "react";

/** Enough of the component stack to name the element and what holds it. */
const STACK_KEPT = 1_500;

/**
 * React threw the server's page away and drew it again (error #418 when the
 * first draw differed from the server's). Its error names no element, so the
 * component stack goes to the console, where the end-to-end journeys keep it
 * (packages/desktop/e2e/harness.ts). The error itself is reported as React
 * does by default. The stack holds component and file names, never content.
 */
export function reportRedraw(error: unknown, info: ErrorInfo) {
	console.error("[redraw]", (info.componentStack ?? "").slice(0, STACK_KEPT));
	reportError(error);
}
