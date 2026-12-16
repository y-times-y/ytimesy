import fs from "node:fs";
import { expect, it } from "vitest";

const source = fs.readFileSync(
	"src/features/workspace/thread-card-data.ts",
	"utf8",
);

it("a chat on a computer shows 'This computer' on its hover card, never a cloud machine or vCPU", () => {
	expect(source).toMatch(/computer: onComputer/);
	expect(source).toMatch(/cloud: !onComputer && Boolean\(chat\.workspaceId\)/);
	expect(source).toMatch(/!onComputer && chat\.workspaceId/);
});

it("the hover card names the computer with the laptop icon", () => {
	const card = fs.readFileSync(
		"src/features/workspace/thread-hover-card.tsx",
		"utf8",
	);
	expect(card).toContain("This computer");
	expect(card).toMatch(/data\.computer \?/);
});
