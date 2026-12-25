import fs from 'node:fs/promises';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

const dir = path.resolve(process.env.VITEST_DOCS ?? '../vitest/docs');

// Snapshot only the published snippets and partials. A directive in an
// article cannot request an arbitrary file or run VitePress code.
const partials = [
	'api/advanced/import-example.md',
	'guide/cli-generated.md',
	'guide/examples/projects-workspace.md',
	'guide/examples/promise-done.md'
];
const includes = {};
const lists = { blog: [], 'guide/recipes': [] };
for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
	if (!entry.isFile()) continue;
	const file = path.join(entry.parentPath, entry.name);
	const relative = path.relative(dir, file).split(path.sep).join('/');
	const folder = path.posix.dirname(relative);
	if (
		partials.includes(relative) ||
		/^(?:config|guide(?:\/[\w-]+)?)\/snippets\/[\w-]+\.ansi$/.test(relative)
	) {
		includes[relative] = stripVTControlCharacters(await fs.readFile(file, 'utf8')).trimEnd();
	} else if (
		Object.hasOwn(lists, folder) &&
		/^[\w-]+\.md$/.test(entry.name) &&
		entry.name !== 'index.md'
	) {
		const title =
			(await fs.readFile(file, 'utf8')).match(/^# (.+)$/m)?.[1] ?? entry.name.slice(0, -3);
		lists[folder].push(`- [${title.replace(/ \{#.*\}$/, '')}](/${relative})`);
	}
}

for (const list of Object.values(lists)) list.sort();

export default {
	site: { name: 'Vitest', repositoryUrl: 'https://github.com/vitest-dev/vitest' },
	content: { dir },
	imageRoot: 'public',
	plugins: [{ use: './plugins/vitepress.mjs', options: { partials, includes, lists } }],
	fragmentAliases: {
		'api/advanced/reporters.md#ontestannotate': '#ontestcaseannotate',
		'api/advanced/reporters.md#reported-tasks': 'api/advanced/test-collection.md#testcollection',
		'api/advanced/vitest.md#init': 'guide/advanced/tests.md#createvitest',
		'api/browser/context.md#prettydom': '#utils',
		'api/expect.md#chai-style-spy-assertions': '#called',
		'api/hooks.md#beforeach': '#beforeeach',
		'config/browser/instances.md#browser': '#browser-instances',
		'config/browser/locators.md#locators-exact': '#browser-locators-exact',
		'config/coverage.md#coverage-experimentalastawareremapping': 'guide/coverage.md#v8-provider',
		'config/importdurations.md#importdurations-thresholds-danger': '#importdurations-thresholds',
		'config/importdurations.md#importdurations-thresholds-warn': '#importdurations-thresholds',
		'config/retry.md#retry-condition': '#condition',
		'config/retry.md#retry-count': '#count',
		'config/retry.md#retry-delay': '#delay',
		'config/server.md#inline': '#server-deps-inline',
		'guide/browser/index.md#typescript': '#browser-option-types',
		'guide/browser/visual-regression-testing.md#how-visual-tests-work':
			'#how-vitest-ensures-screenshot-stability',
		'guide/filtering.md#cli': '#filtering-by-file-name',
		'guide/mocking.md#automocking-algorithm': 'guide/mocking/modules.md#automocking-algorithm',
		'guide/reporters.md#agent-reporter': '#minimal-reporter',
		'guide/reporters.md#default': '#default-reporter',
		'guide/reporters.md#default-reporters': '#built-in-reporters',
		'guide/reporters.md#tree': '#tree-reporter',
		'guide/reporters.md#verbose': '#verbose-reporter'
	}
};
