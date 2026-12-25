// Static equivalents of the components in Ajv's VuePress theme.
const news = [
	['2021-07-22-ajv-microsoft-foss-fund-award', 'Microsoft FOSS award'],
	['2021-05-24-ajv-online-event-video', 'Ajv online event video uploaded'],
	['2021-04-24-ajv-online-event', 'Ajv online event'],
	['2021-03-27-ajv-version-8-released', 'Ajv version 8 is released!'],
	['2021-03-07-ajv-supports-json-type-definition', 'Ajv supports JSON Type Definition'],
	['2020-12-15-ajv-version-7-released', 'Ajv version 7 is released!'],
	['2020-08-14-mozilla-grant-openjs-foundation', 'Mozilla MOSS grant and OpenJS Foundation']
].map(([slug, title]) => `- [${title}](/news/${slug}.md)`);

const wrapper =
	/^<\/?(?:HeroSection|HomeSection|Features|Feature|Sponsors|Columns?|Testimonials?|Projects|FooterColumns?)(?: [^>]*)?>$/;

export default {
	transformMarkdown(source, { file }) {
		let fence;
		let feature;
		return source.replace(/^.+$/gm, (line) => {
			const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
			if (fence) {
				if (marker?.startsWith(fence) && marker === line.trim()) fence = undefined;
				return line;
			}
			if (marker) {
				fence = marker;
				return line;
			}
			// The site already renders a table of contents. Keep badges as
			// visible text without including them in the heading slug.
			if (line === '[[toc]]') return '';
			if (line.startsWith('#'))
				return line.replace(/ <Badge text="([\w :.-]+)"(?: type="warning")?\s*\/>$/, '\n\n**$1**');
			// These guides used the same old link for different options.
			if (file === 'guide/managing-schemas.md')
				return line.replace('(./api.md#options)', '(../options.md#loadschema)');
			if (file === 'guide/async-validation.md')
				return line.replace('(./api.md#options)', '(../options.md#code)');
			if (file === 'guide/modifying-data.md')
				return line
					.replace('(./api.md#options)', '(../options.md#removeadditional)')
					.replace('(./options.md#options)', '(../options.md#usedefaults)');
			if (file === 'news/README.md' && line === '<NewsIndex/>') return news.join('\n');
			if (file === 'news/2020-08-14-mozilla-grant-openjs-foundation.md')
				return line.replace('<img src="/img/gap.svg" width="5%">', ' ');
			if (file !== 'README.md') return line;
			if (line === '<NewsHome/>')
				return news.slice(0, 3).join('\n') + '\n\n[All news](./news/README.md)';
			if (line === '<Contributors />')
				return '[View contributors](https://github.com/ajv-validator/ajv/graphs/contributors)';
			if (line.startsWith('<Feature ')) feature = /link="([^"]+)"/.exec(line)?.[1];
			if (line === '</Feature>') {
				const link = feature;
				feature = undefined;
				return link ? `[Learn more](${link})` : '';
			}
			if (wrapper.test(line)) return '';
			return line.replace(/^<Button link="([^"]+)">([^<]+)<\/Button>$/, '[$2]($1)');
		});
	}
};
