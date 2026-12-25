export default {
	transformMarkdown(markdown, { options }) {
		return markdown.replaceAll('%PRETTIER_VERSION%', options.version);
	}
};
