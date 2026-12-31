export const instructionFile =
	/(?:^|\/)(?:AGENTS(?:\.override)?|CLAUDE|GEMINI|copilot-instructions|SKILL)\.(?:md|markdown)$/i;

// Paths are relative to the selected manual, including for Markdown includes.
export function isDraftSource(source) {
	return /(?:^|\/)_?drafts?\/|(?:^|[/.])_?drafts?\.(?:mdx?|markdown)$/i.test(source);
}

// Only 'draft' is overridable when previewing drafts. Check all flags first
// so an ambiguous or private document cannot opt in via a second flag.
export function visibilityReason(data = {}, source = '') {
	if (instructionFile.test(source)) return 'tool instructions';
	if (!data || typeof data !== 'object' || Array.isArray(data)) return 'invalid frontmatter';
	for (const key of Object.keys(data)) {
		// YAML can turn {private:true} into a key called "private:true".
		// Reject ambiguous spelling without echoing any source values.
		const flag = /^(private|hidden|published|draft)(?=:|$)/i.exec(key.trim())?.[1].toLowerCase();
		if (flag && (key !== flag || typeof data[key] !== 'boolean')) return 'invalid ' + flag;
	}
	if (data.private) return 'private';
	if (data.hidden) return 'hidden';
	if (data.published === false) return 'unpublished';
	if (data.draft || isDraftSource(source)) return 'draft';
}
