const PROMPTS = {
	review: [
		"Review the change you just made as a careful senior engineer would.",
		"List problems first, most serious at the top: bugs, missed edge cases, security, then naming and style.",
		"For each, point at the file and line and say what you would change. Do not edit anything yet.",
	].join("\n"),
	plan: [
		"Before you write any code, give me a short plan:",
		"1. What you will change, file by file.",
		"2. What could break, and how you will check it.",
		"3. Anything you need me to decide.",
		"Wait for my go before starting.",
	].join("\n"),
};

ytimesy.on("action", async ({ slot }) => {
	const text = PROMPTS[slot];
	if (!text) return;
	try {
		await ytimesy.composer.insert(text);
	} catch {
		// No message box on screen (Settings is open, for example): nothing to do.
	}
});
