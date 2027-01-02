var CairnBundle = (() => {
	// Logs the previous step's output under an ordinary key, with a marker the case can find.
	const logInput = async (payload, context) => {
		await context.host.log.warn(`flow-secrets-confined-logged ${payload.options.tag}`, { detail: payload.input });
		return { logged: true };
	};

	return {
		default: {
			'operation:confined-log-input': { id: 'confined-log-input', handler: logInput },
		},
	};
})();
