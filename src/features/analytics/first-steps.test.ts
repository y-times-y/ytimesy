import { expect, it, vi } from "vitest";
import { filteredAnalyticsProperties } from "#/domain/analytics";

const captureAnalytics = vi.fn();
vi.mock("./client", () => ({ captureAnalytics }));

it("counts a step once, and carries nothing but the step", async () => {
	const { noteFirstStep } = await import("./first-steps");
	noteFirstStep("typed");
	noteFirstStep("typed");
	noteFirstStep("model_picker_opened");
	expect(captureAnalytics.mock.calls).toEqual([
		["first_step", { step: "typed" }],
		["first_step", { step: "model_picker_opened" }],
	]);
	expect(
		filteredAnalyticsProperties("first_step", {
			step: "typed",
			text: "private words",
		}),
	).not.toHaveProperty("text");
});
