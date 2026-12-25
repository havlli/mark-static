export default {
	site: {
		name: 'Express',
		repositoryUrl: 'https://github.com/expressjs/expressjs.com',
		repositoryPath: 'src/content/pages/en'
	},
	staticMdx: true,
	imageRoot: '../../../../public',
	plugins: ['./plugins/astro.mjs'],
	// Shared pages link into separate, versioned Astro collections.
	externalLinks: {
		'3x/api': 'https://expressjs.com/en/3x/api/',
		'4x/api/*': 'https://expressjs.com/en/4x/api/',
		'5x/api/*': 'https://expressjs.com/en/5x/api/',
		'5x/guide/*': 'https://expressjs.com/en/5x/guide/',
		'5x/starter/*': 'https://expressjs.com/en/5x/starter/'
	}
};
