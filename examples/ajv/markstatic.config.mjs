const repository = 'https://github.com/ajv-validator/ajv';
const contributing = repository + '/blob/HEAD/CONTRIBUTING.md';

export default {
	site: { name: 'Ajv', repositoryUrl: repository },
	imageRoot: '.vuepress/public',
	plugins: ['./plugins/vuepress.mjs'],
	fallbackImageAlts: {
		'news/2020-08-14-mozilla-grant-openjs-foundation.md': {
			'/img/mozilla.svg': 'Mozilla Open Source Support',
			'/img/openjs.png': 'OpenJS Foundation'
		}
	},
	externalLinks: {
		'contributing.md': contributing,
		'CONTRIBUTING.md': contributing,
		'license.md': repository + '/blob/HEAD/LICENSE',
		'packages/ajv-cli.md': 'https://github.com/ajv-validator/ajv-cli',
		'packages/ajv-formats.md': 'https://github.com/ajv-validator/ajv-formats',
		'packages/ajv-i18n': 'https://github.com/ajv-validator/ajv-i18n'
	},
	fragmentAliases: {
		'guide/api.md#api-addformat': 'api.md#api-addformat',
		'guide/api.md#api-addkeyword': 'api.md#api-addkeyword',
		'guide/api.md#api-compileAsync': 'api.md#api-compileAsync',
		'guide/keywords.md': 'guide/user-keywords.md#user-defined-keywords',
		'guide/docs/standalone.md': 'standalone.md#standalone-validation-code',
		'guide/combining-schemas.md#asynchronous-validation':
			'guide/async-validation.md#asynchronous-validation',
		'guide/managing-schemas.md#asynchronous-schema-compilation': '#asynchronous-schema-loading',
		'api.md#ajv-addformat-name-string-format-format-ajv': '#api-addformat',
		'api.md#reporting-errors': '#validation-errors',
		'json-schema.md#json-schema-draft-2019-09': '#draft-2019-09',
		'json-schema.md#minitems': '#maxitems--minitems',
		'options.md#ajv-constructor-and-methods': 'api.md#ajv-constructor-and-methods',
		'options.md#api-compileAsync': 'api.md#api-compileAsync',
		'strict-mode.md#strict-schema': '#prohibit-ignored-keywords',
		'strict-mode.md#prohibit-unconstrained-tuples': '#unconstrained-tuples'
	}
};
