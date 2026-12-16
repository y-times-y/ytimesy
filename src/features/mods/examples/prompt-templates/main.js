const TEMPLATES = {
	bug: [
		"Bug: ",
		"",
		"What happens:",
		"What I expected:",
		"Steps to reproduce:",
		"1. ",
		"",
		"Find the cause before changing anything, then fix it with a test that fails first.",
	],
	feature: [
		"Feature: ",
		"",
		"Who it is for and why:",
		"What done looks like:",
		"Out of scope:",
		"",
		"Propose the smallest version that works, then build it.",
	],
	refactor: [
		"Refactor: ",
		"",
		"What is hard about the code today:",
		"What must not change (behavior, public API):",
		"",
		"Keep every test passing at each step, and keep each step small.",
	],
};

ytimesy.on("action", async ({ slot }) => {
	const lines = TEMPLATES[slot];
	if (!lines) return;
	try {
		await ytimesy.composer.insert(lines.join("\n"));
	} catch {
		// No message box on screen: nothing to do.
	}
});
