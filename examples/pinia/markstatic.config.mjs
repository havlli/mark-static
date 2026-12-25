export default {
	site: {
		name: 'Pinia',
		repositoryUrl: 'https://github.com/vuejs/pinia',
		repositoryPath: 'packages/docs'
	},
	locales: [
		{ id: 'en', label: 'English' },
		{ id: 'zh', label: '中文' }
	],
	imageRoot: 'public',
	plugins: ['./plugins/vitepress.mjs'],
	fragmentAliases: {
		'core-concepts/actions.md#Without-setup-': '#without-setup',
		'core-concepts/getters.md#Without-setup-': '#without-setup'
	},
	externalLinks: {
		'api/@pinia/testing/interfaces/TestingOptions.html#createSpy-':
			'https://pinia.vuejs.org/api/@pinia/testing/interfaces/TestingOptions.html#createSpy-'
	}
};
