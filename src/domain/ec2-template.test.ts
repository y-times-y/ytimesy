import { describe, expect, it } from "vitest";
import {
	ec2TemplateFromSnapshotId,
	ec2TemplateName,
	ec2TemplateSnapshotId,
	freestyleSnapshotId,
	isEc2TemplateRef,
	isEc2TemplateOfProject,
	TEMPLATE_STALE_AFTER_MS,
	templateIsStale,
} from "./ec2-template";

const NAME_SHAPE = /^[a-z0-9-]{8,64}$/;

describe("ec2TemplateName", () => {
	it("is deterministic, shaped like a workspace id, and differs per project and stamp", () => {
		const at = new Date("2026-12-03T10:00:00Z");
		const a = ec2TemplateName("project-a", at);
		expect(a).toBe(ec2TemplateName("project-a", at));
		expect(a).toMatch(NAME_SHAPE);
		expect(a).not.toBe(ec2TemplateName("project-b", at));
		expect(a).not.toBe(
			ec2TemplateName("project-a", new Date("2026-12-04T10:00:00Z")),
		);
	});

	it("never contains the project id itself", () => {
		expect(
			ec2TemplateName("0f8fad5b-d9cb-469f-a165-70867728950e", new Date()),
		).not.toContain("0f8fad5b");
	});
});

describe("isEc2TemplateOfProject", () => {
	const at = new Date("2026-12-03T10:00:00Z");
	it("accepts only a name derived from this project", () => {
		const name = ec2TemplateName("project-a", at);
		expect(isEc2TemplateOfProject(name, "project-a")).toBe(true);
		expect(isEc2TemplateOfProject(name, "project-b")).toBe(false);
		expect(isEc2TemplateOfProject("anything-else-1234", "project-a")).toBe(
			false,
		);
		expect(isEc2TemplateOfProject("", "project-a")).toBe(false);
	});
});

describe("snapshot id form", () => {
	it("round-trips and is told apart from a Freestyle snapshot id", () => {
		const name = ec2TemplateName("project-a", new Date("2026-12-03T10:00:00Z"));
		const id = ec2TemplateSnapshotId(name);
		expect(ec2TemplateFromSnapshotId(id)).toBe(name);
		expect(ec2TemplateFromSnapshotId("snap-abc123")).toBeNull();
		expect(ec2TemplateFromSnapshotId(null)).toBeNull();
	});
});

describe("templateIsStale", () => {
	const now = new Date("2026-12-10T00:00:00Z");
	it("is stale past the threshold and when the build time is unknown", () => {
		expect(
			templateIsStale(
				new Date(now.getTime() - TEMPLATE_STALE_AFTER_MS + 1),
				now,
			),
		).toBe(false);
		expect(
			templateIsStale(
				new Date(now.getTime() - TEMPLATE_STALE_AFTER_MS - 1),
				now,
			),
		).toBe(true);
		expect(templateIsStale(null, now)).toBe(true);
	});
});

describe("isEc2TemplateRef", () => {
	it("is true only for an id a build recorded for an EC2 template", () => {
		expect(isEc2TemplateRef(ec2TemplateSnapshotId("pabc-1234"))).toBe(true);
		expect(isEc2TemplateRef("snap-1")).toBe(false);
		expect(isEc2TemplateRef("")).toBe(false);
		expect(isEc2TemplateRef(null)).toBe(false);
		expect(isEc2TemplateRef(undefined)).toBe(false);
	});
});

describe("freestyleSnapshotId", () => {
	it("keeps a Freestyle snapshot id and drops an EC2 template ref", () => {
		expect(freestyleSnapshotId("snap-1")).toBe("snap-1");
		expect(freestyleSnapshotId(ec2TemplateSnapshotId("pabc-1234"))).toBeNull();
		expect(freestyleSnapshotId(null)).toBeNull();
	});
});
