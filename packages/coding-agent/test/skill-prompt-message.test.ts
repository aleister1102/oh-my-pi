import { describe, expect, test } from "bun:test";
import { obfuscateRichText } from "@oh-my-pi/pi-coding-agent/atoms";
import {
	buildSkillPromptMessage,
	parseSkillInvocation,
	renderSkillPromptMessage,
	type Skill,
	splitSkillDraft,
} from "@oh-my-pi/pi-coding-agent/extensibility/skills";
import { SecretObfuscator } from "@oh-my-pi/pi-coding-agent/secrets/obfuscator";
import { projectSkillPromptText } from "@oh-my-pi/pi-coding-agent/session/messages";
import { TempDir } from "@oh-my-pi/pi-utils";
import type { RichTextAtom } from "@oh-my-pi/pi-wire";

const header = "---\nname: reviewer\ndescription: Review code\n---";
async function skillFile(dir: TempDir, content: string): Promise<Skill> {
	const filePath = dir.join("SKILL.md");
	await Bun.write(filePath, content);
	return { name: "reviewer", description: "Review code", filePath, baseDir: dir.path(), source: "test" };
}

describe("buildSkillPromptMessage", () => {
	test("renders default user guidance without leaking the raw slash command to the model", async () => {
		await using dir = await TempDir.create("@omp-skill-prompt-");
		const skill = await skillFile(dir, `${header}\n\nReview code carefully.`);
		const args = "focus on risks";
		const prompt = `/skill:reviewer ${args}`;
		const built = await buildSkillPromptMessage([skill], { args, prompt });
		expect(built.message).toContain("Review code carefully.");
		expect(built.message).toContain(`[Skill directory: ${dir.path()}]`);
		expect(built.message).toContain(args);
		expect(built.message).not.toContain("/skill:reviewer");
		expect(built.details).toMatchObject({
			path: skill.filePath,
			args,
			prompt,
			lineCount: 1,
			skills: [{ name: "reviewer", path: skill.filePath, lineCount: 1 }],
		});
	});

	test("renders multiple skills in single prompt", async () => {
		await using dir1 = await TempDir.create("@omp-skill-prompt-");
		await using dir2 = await TempDir.create("@omp-skill-prompt-");
		const first = await skillFile(dir1, `${header}\n\nBody 1`);
		const second: Skill = {
			...(await skillFile(dir2, "---\nname: helper\ndescription: Help\n---\n\nBody 2")),
			name: "helper",
			description: "Help",
		};
		const built = await buildSkillPromptMessage([first, second], {
			args: "do both",
			prompt: "/skill:reviewer /skill:helper do both",
		});
		expect(built.message).toContain('User invoked the "reviewer" skill');
		expect(built.message).toContain(`[Skill directory: ${dir1.path()}]`);
		expect(built.message).toContain('User invoked the "helper" skill');
		expect(built.message).toContain(`[Skill directory: ${dir2.path()}]`);
		expect(built.message).toContain("User: do both");
		expect(built.details.skills).toEqual([
			{ name: "reviewer", path: first.filePath, lineCount: 1 },
			{ name: "helper", path: second.filePath, lineCount: 1 },
		]);
	});

	test("ignores skill selectors inside collapsed pastes and preserves the surrounding draft atoms", async () => {
		await using dir = await TempDir.create("@omp-skill-prompt-");
		const skill = await skillFile(dir, `${header}\n\nReview code carefully.`);
		const pasted: RichTextAtom = {
			type: "paste",
			n: 1,
			content: ["/skill:other example ", { type: "image", n: 1 }],
			wrapped: true,
		};
		const text = "  /skill:other example";
		expect(parseSkillInvocation(text, ["  ", pasted])).toBeUndefined();

		const selector: RichTextAtom = { type: "skill", name: skill.name };
		const secret: RichTextAtom = { type: "secret", id: "deploy-key" };
		const draft = ["  ", pasted, " with ", selector, "  ", secret, "  "];
		const parsed = parseSkillInvocation(text, draft)!;
		const built = await buildSkillPromptMessage([skill], parsed);
		expect(built.details.richText).toEqual([
			"  ",
			pasted,
			" with ",
			{ ...selector, path: skill.filePath },
			"  ",
			secret,
			"  ",
		]);
		expect(built.details.argsRichText).toEqual([pasted, " with ", secret]);
		expect(built.message).toContain("Review code carefully.");
		expect(built.message.endsWith("User: ")).toBe(true);
		expect(built.message).not.toContain("other example");
	});

	test("masks every skill body and its references without storing the wire placeholder", () => {
		const value = "synthetic-private-skill-body-value-56";
		const obfuscator = new SecretObfuscator([], "b".repeat(43));
		const id = "build-key";
		const token = obfuscator.registerNamedSecret(id, value);
		const path = `/tmp/${value}`;
		const built = renderSkillPromptMessage(
			[
				{ skill: { name: "review", filePath: "/tmp/review/SKILL.md", baseDir: "/tmp/review" }, body: "Review." },
				{
					skill: { name: "helper", filePath: `${path}/SKILL.md`, baseDir: path },
					body: `Use ${value} to review the code.`,
				},
			],
			{ args: "ordinary arguments", prompt: "/skill:review /skill:helper ordinary arguments" },
			"user",
			{ maskRichText: rich => obfuscateRichText(rich, obfuscator) },
		);

		expect(built.message).toBe("");
		expect(built.details.argsRichText).toEqual(["ordinary arguments"]);
		expect(built.details.skills?.[1]?.path).toBe("");
		expect(JSON.stringify(built)).not.toContain(value);
		expect(JSON.stringify(built)).not.toContain(token);
		const projected = projectSkillPromptText(built.message, built.details, obfuscator);
		expect(projected).toContain(`Use ${token} to review the code.`);
		expect(projected).toContain("User: ordinary arguments");
	});

	test("binds every recognized skill atom to the loaded file and leaves unknown tokens in the arguments", () => {
		const selector: RichTextAtom = { type: "skill", name: "review", path: "/old/SKILL.md" };
		const split = splitSkillDraft(["/skill:unknown ", selector, " and /skill:lint ", selector], name => {
			if (name === "review") return "/new/SKILL.md";
			if (name === "lint") return "/lint/SKILL.md";
		});
		expect(split?.names).toEqual(["review", "lint"]);
		expect(split?.argsRichText).toEqual(["/skill:unknown and"]);
		expect(split?.richText).toEqual([
			"/skill:unknown ",
			{ ...selector, path: "/new/SKILL.md" },
			" and ",
			{ type: "skill", name: "lint", path: "/lint/SKILL.md" },
			" ",
			{ ...selector, path: "/new/SKILL.md" },
		]);
	});

	test("keeps an ephemeral argument whose editable plain text is empty", () => {
		const skill = { name: "review", filePath: "/tmp/SKILL.md", baseDir: "/tmp" };
		const atom: RichTextAtom = { type: "secret", id: "ephemeral", n: 1, ephemeral: true };
		const parsed = parseSkillInvocation("", [{ type: "skill", name: skill.name }, " ", atom])!;
		const built = renderSkillPromptMessage([{ skill, body: "Review the code." }], parsed);
		expect(built.details.argsRichText).toEqual([atom]);
		expect(built.details.richText?.at(-1)).toEqual(atom);
	});

	test.each(["user", "autoload"] as const)(
		"strips CRLF frontmatter but retains body comments in %s mode",
		async mode => {
			await using dir = await TempDir.create("@omp-skill-prompt-");
			const body = "Review code carefully.\n<!-- Never skip tests. -->";
			const skill = await skillFile(dir, `${header}\n\n${body}\n`.replaceAll("\n", "\r\n"));
			const built = await buildSkillPromptMessage([skill], { args: "" }, mode);
			expect(built.message).toContain(body);
			expect(built.message).not.toContain("description: Review code");
			expect(built.message).not.toContain("name: reviewer");
			if (mode === "autoload") {
				expect(built.message).toContain(`Skill: ${skill.filePath}`);
				expect(built.message).not.toContain("The user has invoked");
				expect(built.message).not.toContain("[Skill directory:");
			}
		},
	);

	test.each([
		[header, "", 0],
		["Plain skill body.\n", "Plain skill body.\n\n---\n", 1],
	] as const)("accepts frontmatter-only and frontmatter-free input", async (raw, prefix, lines) => {
		await using dir = await TempDir.create("@omp-skill-prompt-");
		const built = await buildSkillPromptMessage([await skillFile(dir, raw)], { args: "" }, "autoload");
		expect(built.message).not.toContain("name: reviewer");
		if (prefix) expect(built.message.startsWith(prefix)).toBe(true);
		expect(built.details.lineCount).toBe(lines);
	});
});
