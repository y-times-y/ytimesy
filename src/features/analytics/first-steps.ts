import type { FirstStep } from "#/domain/analytics";
import { captureAnalytics } from "./client";

const noted = new Set<FirstStep>();

/**
 * How far someone got before their first message: which step, never what they
 * typed or picked. Counted once per step and page load.
 */
export function noteFirstStep(step: FirstStep) {
	if (noted.has(step)) return;
	noted.add(step);
	captureAnalytics("first_step", { step });
}
