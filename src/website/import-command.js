import { publicUrl } from '../lib/import-source.js';
import { githubSource } from './try-github.js';

// Keep the pasted address a single literal argument in the copied command.
// Validate the original spelling before URL parsing can normalize it.
export function importCommand(input, resumable = false) {
	let source = input.trim();
	if (!source) return {};
	const github = /^https:\/\/(?:github\.com|raw\.githubusercontent\.com)(?:[/?#]|$)/i.test(source);
	if (github) {
		try {
			source = githubSource(source).url.split('#')[0];
		} catch {
			return {
				error:
					'Copy the address of a GitHub Markdown file, repository or folder, such as https://github.com/owner/project/tree/main/docs.'
			};
		}
	}
	const literal = github ? source.replaceAll('%20', '_') : source;
	if (!publicUrl(literal) || !/^[\w.:@~/-]+$/.test(literal))
		return {
			error: 'Use a public HTTPS address without credentials, spaces, a query or a fragment.'
		};
	return {
		github,
		command:
			'npx mark-static import ' +
			new globalThis.URL(source).href +
			(resumable && !github ? ' --resumable' : '') +
			' --out-dir manual && cd ./manual && npx mark-static dev ./docs'
	};
}
