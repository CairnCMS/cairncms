var CairnBundle = (() => {
	const claim = async () => ({ claimed: 'confined' });
	const status = async () => ({ body: { ok: true } });

	return {
		default: {
			'operation:log': { id: 'log', handler: claim },
			'endpoint:builtin-claim-status': { id: 'builtin-claim-status', handler: status },
		},
	};
})();
