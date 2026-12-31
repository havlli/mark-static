import { githubOptions, publicUrl } from '../lib/import-source.js';

// Keep the pasted address a single literal argument in the copied command.
// Validate the original spelling before URL parsing can normalize it.
export function importCommand(input) {
	const source = input.trim();
	if (!source) return {};
	if (!publicUrl(source) || !/^[\w.:@~/-]+$/.test(source))
		return {
			error: 'Use a public HTTPS address without credentials, spaces, a query or a fragment.'
		};
	const url = new globalThis.URL(source);
	const github = url.hostname === 'github.com';
	if (github) {
		try {
			githubOptions(url);
		} catch {
			return {
				error:
					'Copy the address of a GitHub Markdown file, repository or folder, such as https://github.com/owner/project/tree/main/docs.'
			};
		}
	}
	return {
		github,
		command:
			'npx mark-static import ' +
			url.href +
			' --out-dir manual && cd ./manual && npx mark-static dev ./docs'
	};
}
