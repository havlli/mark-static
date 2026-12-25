export default {
	site: {
		name: 'Got',
		repositoryUrl: 'https://github.com/sindresorhus/got',
		repositoryPath: 'documentation'
	},
	// These articles open with a link back to the README. The three
	// migration guides also share the same first heading.
	fallbackTitles: {
		'1-promise.md': 'Promise API',
		'2-options.md': 'Options',
		'3-streams.md': 'Stream API',
		'4-pagination.md': 'Pagination API',
		'5-https.md': 'Advanced HTTPS API',
		'6-timeout.md': 'Timeout options',
		'7-retry.md': 'Retry API',
		'8-errors.md': 'Errors',
		'9-hooks.md': 'Hooks API',
		'10-instances.md': 'Instances',
		'async-stack-traces.md': 'Capturing async stack traces',
		'cache.md': 'Cache',
		'diagnostics-channel.md': 'Diagnostics Channel',
		'lets-make-a-plugin.md': "Let's make a plugin!",
		'migration-guides/axios.md': 'Axios',
		'migration-guides/nodejs.md': 'Node.js',
		'migration-guides/request.md': 'Request',
		'tips.md': 'Tips',
		'typescript.md': 'TypeScript'
	},
	fragmentAliases: {
		// The first two response headings are event arguments, not the Response API.
		'response.md': '3-streams.md#response-2',
		'typescript.md#handler': '#handlerfunction',
		'2-options.md#merge': '#optionsmergeother-options--optionsinit',
		'2-options.md#rejectunauthorized': '5-https.md#rejectunauthorized',
		'3-streams.md#uploadprogress': '#streamonuploadprogress-',
		'3-streams.md#downloadprogress': '#streamondownloadprogress-',
		'tips.md#proxy': '#proxying'
	}
};
