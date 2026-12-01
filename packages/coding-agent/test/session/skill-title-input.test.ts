import { describe, expect, it } from "bun:test";
import {
	skillPromptTitleInput,
	titleTextFromSkillPrompt,
} from "@oh-my-pi/pi-coding-agent/session/transcript/skill-title-input";
import { formatTitleConversationContext } from "../../src/tiny/message-preproc";
import { renderSkillPromptMessage } from "../../src/extensibility/skills";

const args = "issues/07-manual-llm.md 创建临时工作树实现";

it("skillPromptTitleInput prefers the operator chip, else reconstructs /skill:name args", () => {
	const chip = "/skill:implement issues/08-app-settings.md";
	expect(skillPromptTitleInput({ name: "implement", args, queueChipText: chip })).toBe(chip);
	expect(skillPromptTitleInput({ name: "implement", args })).toBe(`/skill:implement ${args}`);
});

it("titleTextFromSkillPrompt reads user skill-prompt args, ignoring body fields and autoloaded prompts", () => {
	const prompt = { role: "custom", customType: "skill-prompt", attribution: "user" } as const;
	const details = { name: "implement", path: "/tmp/implement/SKILL.md", args, lineCount: 20 };
	const text = titleTextFromSkillPrompt({ ...prompt, details });
	expect(text).toBe(`/skill:implement ${args}`);
	expect(titleTextFromSkillPrompt({ ...prompt, attribution: "agent", details })).toBeUndefined();

	// The replan title envelope keeps the args in the user turn alongside assistant text.
	const context = formatTitleConversationContext([
		{ role: "user", text },
		{ role: "assistant", text: "先读 implement 技能、ticket 07" },
	]);
	expect(context).toContain("07-manual-llm.md");
	expect(context).toContain("ticket 07");
	expect(context).not.toContain("SKILL.md");
});

describe("multi-skill prompt title", () => {
	it("titles a two-skill submission from the full draft, not only the first skill", () => {
		// ACP and RPC send no queue chip, so the live title reads the persisted `details.prompt`.
		const built = renderSkillPromptMessage(
			[
				{ skill: { name: "alpha", filePath: "/skills/alpha/SKILL.md", baseDir: "/skills/alpha" }, body: "Alpha" },
				{ skill: { name: "beta", filePath: "/skills/beta/SKILL.md", baseDir: "/skills/beta" }, body: "Beta" },
			],
			{ args: "inspect", prompt: "/skill:alpha /skill:beta inspect" },
		);
		expect(
			titleTextFromSkillPrompt({
				role: "custom",
				customType: "skill-prompt",
				attribution: "user",
				details: built.details,
			}),
		).toBe("/skill:alpha /skill:beta inspect");
	});
});
