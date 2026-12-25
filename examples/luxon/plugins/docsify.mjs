export default {
	transformMarkdown(markdown, { file, mapUnfenced }) {
		if (file === 'home.md' && !/^---\r?\n/.test(markdown)) {
			markdown = '---\norder: -1\n---\n' + markdown;
		}
		return mapUnfenced(markdown, (text) =>
			text
				.replace(/(\]\([^\s)]+)\s+['"]:ignore['"]\)/g, '$1)')
				.replaceAll(
					'](../class/src/datetime.js~DateTime.html#static-method-local)',
					'](https://moment.github.io/luxon/api-docs/index.html#datetimelocal)'
				)
		);
	}
};
