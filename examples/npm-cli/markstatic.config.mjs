import path from 'node:path';
import { readSections } from './sections.mjs';

// Point at a checkout to expand its templates. Already generated docs/content
// can also be passed directly to the CLI without any environment variables.
const root = process.env.NPM_CLI_ROOT;
export default {
	site: {
		name: 'npm CLI',
		repositoryUrl: 'https://github.com/npm/cli',
		repositoryPath: 'docs/lib/content'
	},
	content: root ? { dir: path.resolve(root, 'docs/lib/content') } : undefined,
	externalLinks: {
		'about-access-tokens#about-legacy-tokens': 'https://docs.npmjs.com/about-access-tokens/'
	},
	plugins: [
		{
			use: './plugins/npm-docs.mjs',
			options: root ? await readSections(root, process.env.NPM_CLI_PACKAGE) : {}
		}
	]
};
