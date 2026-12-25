export default {
	site: {
		name: 'Undici',
		repositoryUrl: 'https://github.com/nodejs/undici',
		repositoryPath: 'docs/docs'
	},
	repositoryLinks: {
		api: 'docs/docs/api/',
		examples: 'docs/examples/'
	},
	fragmentAliases: {
		// The method sections now document their own options and callbacks.
		'api/Dispatcher.md#parameter-requestoptions': '#dispatcherrequestoptions-callback',
		'api/Dispatcher.md#parameter-streamoptions': '#dispatcherstreamoptions-factory-callback',
		'api/Dispatcher.md#parameter-pipelineoptions': '#dispatcherpipelineoptions-handler',
		'api/Dispatcher.md#parameter-connectoptions': '#dispatcherconnectoptions-callback',
		'api/Dispatcher.md#parameter-upgradeoptions': '#dispatcherupgradeoptions-callback',
		'api/Dispatcher.md#parameter-dispatchhandler': '#dispatcherdispatchoptions-handler',
		'api/Dispatcher.md#dispatcherclosecallback-promise': '#dispatcherclosecallback',
		'api/Dispatcher.md#dispatcherdestroyerror-callback-promise': '#dispatcherdestroyerror-callback',
		'api/Dispatcher.md#dedupe': 'api/Interceptors.md#interceptorsdeduplicateopts',
		'api/Dispatcher.md#setglobaldispatcherdispatcher':
			'index.md#undicisetglobaldispatcherdispatcher',
		'api/Errors.md#undicierrorsundiciinvalidargumenterror': '#class-invalidargumenterror',
		'api/Errors.md#undicierrorsundicierror': '#class-undicierror'
	}
};
