import path from 'node:path';

function include(file, name, includes) {
	const target = path.posix.join(path.posix.dirname(file), name);
	if (!Object.hasOwn(includes, target)) throw new Error('Missing Vitest include: ' + target);
	return includes[target];
}

// Some CLI entries link to config sections that only exist in the generated
// reference. Use their actual descriptions and flags on the config page.
function missingOptions(source, file, cli) {
	const match = /^config\/(diff|typecheck)\.md$/.exec(file);
	if (!match) return source;
	const documented = new Set(Array.from(source.matchAll(/^## (\S+)/gm), (m) => m[1]));
	for (const section of cli.split(/^### /m)) {
		const name = section.split('\n', 1)[0].trim();
		if (!name.startsWith(match[1] + '.') || documented.has(name)) continue;
		source += '\n\n## ' + section.replace(/^- \*\*Config:\*\* .*\n/m, '').trim() + '\n';
	}
	return source;
}

// A few VitePress notices end their nested code group and the notice
// with one delimiter. Expand the implicit endings for the strict parser.
function closeGroups(source, mapUnfenced) {
	const stack = [];
	return mapUnfenced(source, (text) =>
		text.replace(/^(?=\S).+$/gm, (line) => {
			let prefix = '';
			if (stack.length > 1 && stack.at(-1) === 'code-group' && line !== ':::') {
				stack.pop();
				prefix = ':::\n\n';
			}
			if (line.startsWith('## ') && stack.length) {
				prefix += ':::\n'.repeat(stack.length) + '\n';
				stack.length = 0;
			}
			if (line === ':::') stack.pop();
			else {
				const kind = /^:::\s*([\w-]+)/.exec(line)?.[1];
				if (kind) stack.push(kind);
			}
			return prefix + line;
		})
	);
}

export default {
	transformMarkdown(source, { file, options, mapUnfenced }) {
		const { includes, lists, partials } = options;
		if (file === 'AGENTS.md' || partials.includes(file)) return '---\ndraft: true\n---\n' + source;
		source = missingOptions(
			source.replaceAll('\r\n', '\n'),
			file,
			includes['guide/cli-generated.md']
		);
		if (
			[
				'api/assert.md',
				'api/mock.md',
				'config/globalsetup.md',
				'guide/reporters.md',
				'guide/browser/index.md'
			].includes(file)
		)
			source = closeGroups(source, mapUnfenced);
		source = mapUnfenced(source, (text) =>
			text
				.replace(/^<!--@include: (.+?)-->$/gm, (_, name) => include(file, name, includes))
				.replace(/^<<< (\S+\.ansi)(?: \[([^\]]+)\])?$/gm, (_, name, title) => {
					const output = include(file, name, includes);
					const fence = '`'.repeat(
						Math.max(3, ...Array.from(output.matchAll(/`+/g), (m) => m[0].length + 1))
					);
					return (title ? '**' + title + '**\n\n' : '') + fence + 'text\n' + output + '\n' + fence;
				})
		);
		// Included Markdown and terminal output can contain their own fences.
		return mapUnfenced(source, (text) =>
			text
				.replace(
					/^<Home \/>$/m,
					'# Vitest\n\n[Get started](/guide/) · [API](/api/test) · [Configuration](/config/)'
				)
				.replace(/^<BlogIndex \/>$/m, lists.blog.join('\n'))
				.replace(/^<RecipesIndex \/>$/m, lists['guide/recipes'].join('\n'))
				.replace(
					/^<SupportedVersions \/>$/m,
					'[Check supported versions](https://vitest.dev/releases#supported-versions)'
				)
				.replace(
					/^<VPTeamPage>[\s\S]*?<\/VPTeamPage>/m,
					'# Meet the Team\n\n[Team members and emeriti](https://vitest.dev/team)'
				)
				.replace(
					/^<FeaturesList [^>]+>$/m,
					'[Watch mode](#watch-mode) · [Test filtering](#test-filtering) · [Snapshots](#snapshot) · [Mocking](#mocking) · [Coverage](#coverage) · [Type testing](#type-testing)'
				)
				.replace(/^<div h-2 \/>$/m, '')
				.replace(/^<CourseLink href="([^"]+)">(.+)<\/CourseLink>$/gm, '[$2]($1)')
				.replace(
					/^<div class="migration-actions">\n +<ChangelogButton href="([^"]+)" \/>\n +<CopyPrompt prompt="([^"]+)" \/>\n<\/div>$/m,
					'[Changelog]($1)\n\n:::details Migration prompt\n$2\n:::'
				)
				.replace(/^(#+ .+)$/gm, (line) => {
					const labels = [];
					const heading = line.replace(
						/ <(Version|Badge)\b[^>]*>([^<]*)<\/\1>| <(CRoot|Experimental|Advanced|Deprecated) \/>/g,
						(_, tag, text, label) => {
							labels.push(label === 'CRoot' ? 'Root config' : label || text);
							return '';
						}
					);
					return labels.length ? heading + '\n\n**' + labels.join(' · ') + '**' : line;
				})
				.replaceAll('<CRoot />', '**Root config**')
				.replaceAll('<Experimental />', '**Experimental**')
				.replaceAll('<ArrowDown />', '<br>↓<br>')
				.replaceAll('<ArrowLoop />', '↻')
		);
	}
};
