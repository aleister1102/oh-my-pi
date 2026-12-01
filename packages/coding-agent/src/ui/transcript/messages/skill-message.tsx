/** @jsxImportSource @oh-my-pi/pi-tui */
/**
 * A user-invoked skill: a user-toned card headed by the skill chip (linked to
 * its SKILL.md) and the prompt's size, the user's draft always visible, and
 * the loaded skill prompt behind a disclosure.
 *
 * The terminal draws one of two layouts, chosen by where `/skill:<name>` sat
 * in the draft: a callout with a skill-colored rail when it led the draft
 * (the chip and size head it, the rest of the draft under them), or the
 * draft as a plain user bubble with the chip inline when it sat mid-prompt
 * (the callout then only holds the expanded prompt).
 *
 * Terminal look: `omp.skill` (`src/ui/styles/messages/skill.ts`).
 */
import { type JSXNode, type Reactive, read } from "@oh-my-pi/pi-tui";
import type { TspSpan } from "@oh-my-pi/pi-wire";
import { expandUnwrappedPastes, legacyTextToRichText, richTextToMarkdownView, richTextToSpans } from "../../../atoms";
import { splitSkillDraft } from "../../../extensibility/skills";
import { skillPromptModelRichText, type SkillPromptDetails } from "../../../session/messages";
import { buildAtomHovercard } from "../atom-hovercard";
import type { GlowingKeyword } from "../../composer/magic-keywords";
import { cardExpansion } from "../expansion";
import { attachmentLinks } from "../image-links";
import { providerTextView } from "../provider-text";
import { keywordMarks } from "./user-message";

/** What a skill row shows. */
export interface SkillMessageProps {
	readonly content: string | readonly { readonly type: string; readonly text?: string }[];
	readonly details?: Partial<SkillPromptDetails>;
	/** Files of attached images by chip number − 1. */
	readonly imageLinks?: readonly (string | undefined)[];
	readonly expanded: Reactive<boolean>;
	readonly onToggle?: (expanded: boolean) => void;
	/** Magic keywords that glow in the draft (the enabled ones); none when absent. */
	readonly magicKeywords?: Reactive<readonly GlowingKeyword[]>;
}

function promptText(content: SkillMessageProps["content"]): string {
	if (typeof content === "string") return content;
	return content.flatMap(part => (part.type === "text" && part.text !== undefined ? [part.text] : [])).join("\n");
}

/** A skill invocation. */
export function SkillMessage(props: SkillMessageProps): JSXNode {
	const details = props.details;
	const loaded = details?.skills?.length
		? details.skills
		: [{ name: details?.name?.trim() || "unknown", path: details?.path, lineCount: details?.lineCount }];
	const byName = new Map(loaded.map(skill => [skill.name, skill]));
	const token = `/skill:${loaded[0]!.name}`;
	const prompt = details?.prompt ?? (details?.args ? `${token} ${details.args}` : token);
	// Legacy rows stored selectors as text. Resolve only the skills the dispatcher loaded.
	let richText = details?.richText;
	if (richText === undefined) {
		const legacy = legacyTextToRichText(prompt);
		richText =
			splitSkillDraft(legacy, name => {
				const skill = byName.get(name);
				return skill && (skill.path || true);
			})?.richText ?? legacy;
	}
	const leadingSkills = new Set<string>();
	let draftStart = 0;
	for (const [index, part] of richText.entries()) {
		if (typeof part === "string" && part.trim() === "") continue;
		if (typeof part === "string" || part.type !== "skill" || !byName.has(part.name) || leadingSkills.has(part.name)) {
			break;
		}
		leadingSkills.add(part.name);
		draftStart = index + 1;
	}
	const leading = leadingSkills.size > 0;
	const rest = leading ? richText.slice(draftStart) : undefined;
	const headerSkills = leading ? [...leadingSkills].map(name => byName.get(name)!) : loaded;
	if (rest) {
		const start = rest[0];
		const end = rest[rest.length - 1];
		if (typeof start === "string") rest[0] = rest.length === 1 ? start.trim() : start.trimStart();
		if (rest.length > 1 && typeof end === "string") rest[rest.length - 1] = end.trimEnd();
	}
	const head: TspSpan[] = [];
	const header = headerSkills.map(({ name, path, lineCount }) => {
		const span = richTextToSpans({ type: "skill", name, path })[0]!;
		const lines = lineCount === undefined ? undefined : `${lineCount} ${lineCount === 1 ? "line" : "lines"}`;
		if (head.length > 0) head.push({ t: "  " });
		head.push(span);
		if (lines) head.push({ t: `  ${lines}`, s: "muted" });
		return { label: span.t, path, lines };
	});
	const promptSource = promptText(props.content);
	const modelBody = skillPromptModelRichText(promptSource, details);
	const promptView = modelBody === undefined ? providerTextView(promptSource) : richTextToMarkdownView(modelBody);
	const text = promptView?.text ?? promptSource;
	const display = richTextToMarkdownView(expandUnwrappedPastes(attachmentLinks(rest ?? richText, props.imageLinks)), {
		hovercard: atom =>
			buildAtomHovercard(atom, {
				sourcePath:
					atom.type === "image" || atom.type === "video"
						? (atom.link ?? props.imageLinks?.[atom.n - 1])
						: undefined,
			}),
	});
	const { expanded, toggle } = cardExpansion(props.expanded, props.onToggle);
	return (
		<card
			role="omp.skill"
			tone="user"
			head={head}
			term={() => ({
				header,
				leading,
				draft: display.text,
				chips: display.termChips,
				prompt: text,
				promptChips: promptView?.termChips,
				expanded: expanded(),
				keywords: read(props.magicKeywords) ?? [],
			})}
		>
			{display.text && (
				<md
					text={display.text}
					marks={() => keywordMarks(display, display.marks, read(props.magicKeywords) ?? [])}
				/>
			)}
			<section
				key="prompt"
				head={[{ t: "prompt", s: "muted" }]}
				role="omp.skill.prompt"
				collapsible
				collapsed={() => !expanded()}
				onToggle={toggle}
			>
				{() => expanded() && text && <md text={text} marks={promptView?.marks} />}
			</section>
		</card>
	);
}
