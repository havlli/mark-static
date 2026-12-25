import shared from './markstatic.config.mjs';

export default {
	site: { name: shared.site.name, repositoryUrl: shared.site.repositoryUrl },
	staticMdx: true,
	plugins: [{ use: './plugins/astro.mjs', options: { local: true } }],
	externalLinks: {
		'blog/2026-11-17-express-tracing-channels':
			'https://expressjs.com/en/blog/2026-11-17-express-tracing-channels/'
	}
};
