/**
 * Mark Static project configuration.
 *
 * Scaffolded sites should be able to change identity, content location,
 * deployment base paths, and high-level theme choices from this file.
 */
const description =
	'Turn a Markdown folder into a searchable static site with zero configuration. Preview locally, check links and publish to any static host.';

export default {
	site: {
		name: 'mark-static',
		description,
		docsLabel: 'Documentation',
		repositoryUrl: 'https://github.com/havlli/mark-static',
		basePath: '/mark-static',
		language: 'en'
	},
	content: {
		dir: 'static/content'
	},
	theme: {
		skeleton: 'wintry',
		preset: 'default',
		background: 'aurora'
	},
	homepage: {
		title: 'Markdown to searchable documentation',
		description,
		primaryLabel: 'Documentation',
		secondaryLabel: 'View on GitHub'
	}
};
