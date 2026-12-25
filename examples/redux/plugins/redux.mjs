// Convert the known embeds to their static public links. Never load a JSX
// module, evaluate a prop, or start a sandbox during a documentation build.
function embed(_, component, attributes) {
	const props = Object.fromEntries(
		Array.from(attributes.matchAll(/(\w+)="([^"]*)"/g), (m) => [m[1], m[2]])
	);
	const { repo, ref, path, file, title, id, href, linkText } = props;
	if (component === 'VideoEmbed') return '[' + linkText + '](' + href + ')';
	if (component === 'LiteYouTubeEmbed')
		return '[' + title + '](https://www.youtube.com/watch?v=' + id + ')';
	const tree = repo + '/tree/' + ref + (path ? '/' + path : '');
	const query = file ? '?file=' + encodeURIComponent(file) : '';
	return (
		'**' +
		title +
		'**\n\n[Open in StackBlitz](https://stackblitz.com/github/' +
		tree +
		query +
		') · [View source on GitHub](https://github.com/' +
		tree +
		')'
	);
}

export default {
	transformMarkdown(source, { file, options: { notes, errors }, mapUnfenced }) {
		if (Object.keys(notes).some((name) => file === 'components/_' + name + '.mdx'))
			return '---\ndraft: true\n---\n' + source;
		return mapUnfenced(source.replaceAll('\r\n', '\n'), (text) => {
			if (file === 'usage/structuring-reducers/RefactoringReducersExample.md')
				text = text.replace('](../reducing-boilerplate)', '](../ReducingBoilerplate.md)');
			if (file === 'usage/nextjs.mdx')
				text = text.replace(/(:::tip Summary\n[^:]*?)(?=^## What's Next)/m, '$1:::\n\n');
			if (file === 'faq/ImmutableData.md')
				text = text.replace(/^#### How does `combineReducers`/m, '### How does `combineReducers`');
			return text
				.replace(
					/^import (?:\{ (?:DetailedExplanation|LiveExample|VideoEmbed) \}|CoreApiNote|FundamentalsWarning|HandWrittenReducersNote|LiteYouTubeEmbed|ErrorCodesPage|errorCodes) from ['"][^'"\n]+['"];?$/gm,
					''
				)
				.replace(/^import 'react-lite-youtube-embed\/dist\/LiteYouTubeEmbed.css';?$/gm, '')
				.replace(/^\{\/\* Anchor for .*\*\/\}$/gm, '')
				.replace(
					/^<(CoreApiNote|FundamentalsWarning|HandWrittenReducersNote)\s*\/>$/gm,
					(_, name) => notes[name].trim().replaceAll('](../', '](/')
				)
				.replace(/^<ErrorCodesPage errorCodes=\{errorCodes\} \/>$/m, () =>
					Object.entries(errors)
						.map(([code, message]) => '## Error ' + code + '\n\n' + message)
						.join('\n\n')
				)
				.replace(
					/^<DetailedExplanation(?: title=(?:"([^"]+)"|\{`([^`]+)`\}))? *>$/gm,
					(_, title, literal) => ':::details ' + (title || literal || 'Detailed Explanation')
				)
				.replace(/^<\/DetailedExplanation>$/gm, ':::')
				.replace(/^<(LiveExample|VideoEmbed|LiteYouTubeEmbed)\b([^<>]*)\/>$/gm, embed);
		});
	}
};
