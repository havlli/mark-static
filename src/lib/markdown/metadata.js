import GithubSlugger from 'github-slugger';
import matter from 'gray-matter';
import { Lexer, walkTokens } from 'marked';

export function parseMarkdown(markdown) {
	// Treat documentation as data, including when previewing another repository.
	// A leading horizontal rule without a closing delimiter is ordinary Markdown.
	if (!/^\uFEFF?---/.test(markdown) || !/\n---[ \t]*\r?(?:\n|$)/.test(markdown)) {
		return { content: markdown, data: {} };
	}
	return matter(markdown, {
		engines: {
			javascript() {
				throw new Error('JavaScript frontmatter is not supported. Use YAML or JSON.');
			}
		}
	});
}

export function headingTitle(tokens) {
	return tokens
		.map((token) => (token.tokens ? headingTitle(token.tokens) : (token.text ?? token.raw)))
		.join('');
}

export function extractHeadings(markdown) {
	const headings = [];
	const slugger = new GithubSlugger();
	walkTokens(Lexer.lex(markdown), (token) => {
		if (token.type !== 'heading') return;
		const title = headingTitle(token.tokens);
		headings.push({ depth: token.depth, id: slugger.slug(title), title });
	});
	return headings;
}
