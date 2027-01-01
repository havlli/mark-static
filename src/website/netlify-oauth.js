export function publicClientId(value) {
	const id = value?.trim() ?? '';
	if (id && (!/^[\w.-]{3,160}$/.test(id) || /^nfp_/i.test(id)))
		throw new Error('Expected only the public OAuth application ID in VITE_NETLIFY_CLIENT_ID.');
	return id;
}

// Netlify's browser OAuth example uses the implicit grant. Keep both the
// one-time state and credential in memory in the tab that owns the preview.
// https://github.com/netlify/examples/tree/main/examples/oauth-pat-generation
export async function connectNetlify(clientId, callbackPath, { browser = window, signal } = {}) {
	const { origin } = browser.location;
	const redirect = new globalThis.URL(callbackPath, origin);
	if (
		!clientId?.trim() ||
		redirect.origin !== origin ||
		redirect.username ||
		redirect.password ||
		redirect.search ||
		redirect.hash ||
		!redirect.pathname.endsWith('/netlify-callback.html') ||
		(redirect.protocol !== 'https:' &&
			!(
				redirect.protocol === 'http:' &&
				['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname)
			))
	)
		throw new Error('Netlify sign-in is unavailable here. You can still use Netlify Drop.');

	const state = browser.crypto.randomUUID();
	const auth = new globalThis.URL('https://app.netlify.com/authorize');
	auth.searchParams.set('client_id', clientId.trim());
	auth.searchParams.set('response_type', 'token');
	auth.searchParams.set('redirect_uri', redirect.href);
	auth.searchParams.set('state', state);

	const popup = browser.open(auth.href, '_blank', 'popup,width=600,height=720');
	if (!popup) throw new Error('Allow pop-ups to connect with Netlify, or use Netlify Drop.');

	return new Promise((resolve, reject) => {
		function finish(error, token) {
			browser.clearInterval(closed);
			browser.clearTimeout(timeout);
			browser.removeEventListener('message', receive);
			signal?.removeEventListener('abort', cancel);
			popup.close();
			if (error) reject(new Error(error));
			else resolve(token);
		}
		function cancel() {
			finish('Netlify sign-in was cancelled.');
		}
		function receive(event) {
			if (
				event.origin !== origin ||
				event.source !== popup ||
				event.data?.type !== 'mark-static:netlify'
			)
				return;
			try {
				// The callback scrubs the fragment before notifying its opener.
				if (popup.location.href !== redirect.href) return;
			} catch {
				return; // The popup has navigated away to another origin.
			}
			const fragment = event.data.fragment;
			if (typeof fragment !== 'string') return;
			const params = new globalThis.URLSearchParams(fragment);
			if (params.getAll('state').length !== 1 || params.get('state') !== state)
				return finish('Could not verify the Netlify sign-in. Please reconnect.');
			const token = params.get('access_token');
			if (
				params.has('error') ||
				params.getAll('access_token').length !== 1 ||
				!token ||
				!/^[a-z\d._~+/-]+=*$/i.test(token)
			)
				return finish('Netlify did not grant access. Reconnect or use Netlify Drop.');
			finish(null, token);
		}

		const closed = browser.setInterval(() => {
			if (popup.closed) cancel();
		}, 500);
		const timeout = browser.setTimeout(
			() => finish('Netlify sign-in timed out. Please reconnect.'),
			300000
		);
		browser.addEventListener('message', receive);
		signal?.addEventListener('abort', cancel, { once: true });
		if (signal?.aborted) cancel();
	});
}
