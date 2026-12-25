export default {
	site: { name: 'Prettier', repositoryUrl: 'https://github.com/prettier/prettier' },
	imageRoot: '../website/static',
	// Match the install examples from website/versioned_docs/version-stable.
	plugins: [{ use: './plugins/prettier-docs.mjs', options: { version: '3.10.3' } }]
};
