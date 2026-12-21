import { describe, expect, it } from "vitest";
import { pluginCodeFacts } from "./plugin-approval";

describe("pluginCodeFacts", () => {
	it("reads the tools, hooks, data keys and handlers a plugin's code names", () => {
		const facts = pluginCodeFacts(`exports.activate = (ytimesy) => {
	ytimesy.tools.register({ name: "run_tests", description: "x", run: () => "" });
	ytimesy.hooks.on("turn.finished", () => {});
	ytimesy.data.publish("prs", {});
	ytimesy.data.publish("prs", {});
	ytimesy.data.handle("refresh", async () => ({}));
};`);
		expect(facts).toEqual({
			tools: ["run_tests"],
			hooks: ["turn.finished"],
			dataKeys: ["prs"],
			handlers: ["refresh"],
		});
	});
	it("finds nothing in code that names nothing", () => {
		expect(pluginCodeFacts("exports.activate = () => {}")).toEqual({
			tools: [],
			hooks: [],
			dataKeys: [],
			handlers: [],
		});
	});
});
