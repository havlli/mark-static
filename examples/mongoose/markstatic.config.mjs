export default {
	site: { name: 'Mongoose', repositoryUrl: 'https://github.com/Automattic/mongoose' },
	plugins: ['./plugins/api.mjs'],
	externalLinks: {
		'api/*': 'https://mongoosejs.com/docs/api/',
		'docs/4.x/docs/connections.html#use-mongo-client':
			'https://mongoosejs.com/docs/4.x/docs/connections.html#use-mongo-client'
	}
};
