import { describe, expect, it } from "vitest";
import {
	bareStaticImports,
	unresolvedImports,
} from "../scripts/origin-boot-check";

describe("the packages a release's server files import", () => {
	it("lists bare package names from static imports, multi-line ones and bare side-effect imports included", () => {
		const source = [
			'import { a } from "jose";',
			"import {",
			"  b,",
			"  c,",
			'} from "@opentelemetry/semantic-conventions";',
			'import "side-effect-package";',
			'export { d } from "better-auth/plugins";',
			'import fs from "node:fs";',
			'import path from "path";',
			'import local from "./local.js";',
			'import abs from "/abs/file.js";',
		].join("\n");
		expect(bareStaticImports(source)).toEqual([
			"@opentelemetry/semantic-conventions",
			"better-auth/plugins",
			"jose",
			"side-effect-package",
		]);
	});

	it("ignores dynamic imports and import-looking text inside strings and comments", () => {
		const source = [
			'const lazy = () => import("optional-peer");',
			'// import x from "in-a-comment";',
			'const text = "import y from \\"in-a-string\\"";',
			'const html = `import z from "in-a-template"`;',
		].join("\n");
		expect(bareStaticImports(source)).toEqual([]);
	});

	it("reports a package that cannot be resolved once, with the first file (by name) that needs it", () => {
		const files = new Map([
			[
				"output/server/app/server-node.js",
				'import { x } from "jose";\nimport y from "react";',
			],
			[
				"output/server/app/assets/factory.js",
				'import z from "jose";\nimport o from "@opentelemetry/api";',
			],
			["origin.mjs", 'import w from "react";'],
		]);
		const resolvable = new Set(["react"]);
		expect(unresolvedImports(files, (name) => resolvable.has(name))).toEqual([
			{
				name: "@opentelemetry/api",
				file: "output/server/app/assets/factory.js",
			},
			{ name: "jose", file: "output/server/app/assets/factory.js" },
		]);
	});
});
