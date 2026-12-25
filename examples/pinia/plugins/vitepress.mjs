// The translated TypeDoc pages repeat parameter and return headings for
// each signature. Give each overload its own section in the outline.
function signatures(text, file, counts) {
	if (file === 'zh/api/interfaces/pinia_testing.TestingOptions.md') {
		text = text.replace(/^▸ \(\.\.\.`args`\)/m, '#### 返回的函数\n\n$&');
	}
	return text
		.replace(/^• `set` \*\*(\w+)\*\*/gm, '### $1（set）\n\n$&')
		.replace(/^#### 返回值 \{returns\}$/gm, '#### 返回值 {#returns}')
		.replace(/^▸ \*\*([^*\n]+)\*\*/gm, (signature, name) => {
			const count = (counts.get(name) ?? 0) + 1;
			counts.set(name, count);
			return count === 1 ? signature : '### ' + name + '（重载 ' + count + '）\n\n' + signature;
		});
}

export default {
	transformMarkdown(markdown, { file, mapUnfenced }) {
		const counts = new Map();
		return mapUnfenced(markdown, (text) => {
			if (file.startsWith('zh/api/')) return signatures(text, file, counts);
			if (file === 'index.md' || file === 'zh/index.md') {
				text = text.replace(
					/<script setup>\s*import HomeSponsors [^<]+<\/script>\s*<HomeSponsors\s*\/>/,
					''
				);
			}
			return text
				.replace(/^<(?:MasteringPiniaLink|VueSchoolLink)\s+([^>]+)\/>/gm, (tag, attrs) => {
					const title = attrs.match(/\btitle="([^"]+)"/)?.[1];
					const href =
						attrs.match(/\bmp-link="(https:\/\/[^"]+)"/)?.[1] ??
						attrs.match(/\bhref="(https:\/\/[^"]+)"/)?.[1];
					return title && href ? '[' + title + '](' + href + ')' : tag;
				})
				.replace(
					/^<VueMasteryLogoLink for="pinia-cheat-sheet">\s*<\/VueMasteryLogoLink>/gm,
					'[Pinia ' +
						(file.startsWith('zh/') ? '速查表' : 'cheat sheet') +
						'](https://www.vuemastery.com/pinia?coupon=PINIA-DOCS&via=eduardo)'
				);
		});
	}
};
