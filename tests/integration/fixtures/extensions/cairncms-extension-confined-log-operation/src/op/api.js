export default {
	id: 'confined-log-input',
	handler: async (payload, { host }) => {
		await host.log.warn(`flow-secrets-confined-logged ${payload.options.tag}`, { detail: payload.input });
		return { logged: true };
	},
};
