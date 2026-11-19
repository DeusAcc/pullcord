// Local-preview stand-in for @forge/bridge (only with PULLCORD_LOCAL=1); never in the deployed bundle.
export const invoke = async () => { throw new Error('no bridge'); };
export const realtime = { subscribeGlobal: async () => ({ unsubscribe() {} }) };
export const view = { getContext: async () => ({}), createHistory: async () => { throw new Error('no history'); }, theme: { enable: async () => {} } };
export const requestJira = async () => ({ ok: false });
export const router = { navigate: async () => {}, getUrl: async () => null };
