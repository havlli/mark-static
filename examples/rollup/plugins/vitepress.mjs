export default {
	transformMarkdown(source, { file }) {
		// The static redirect replaces both script-only VitePress pages.
		if (
			(file === 'guide/en.md' || file === 'guide/en/index.md') &&
			source.startsWith('Resolving legacy link')
		)
			return '---\ndraft: true\n---\n' + source;
		if (file === 'index.md' && source.includes('layout: home'))
			return source + '\n\n# Rollup\n\n[Get started](./introduction/index.md)\n';
		if (file === 'repl/index.md')
			return source.replace(
				'<ReplMain/>',
				'# REPL\n\n[Open the interactive REPL](https://rollupjs.org/repl/)'
			);
		return source;
	}
};
