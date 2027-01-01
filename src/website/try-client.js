/* global Worker, URL */
// Keep a pending refresh isolated from the active preview. Each worker
// processes one UI request at a time and owns its file handles.
export function readerClient() {
	const worker = new Worker(new URL('./try-worker.js', import.meta.url), { type: 'module' });
	let cancel;
	return {
		close() {
			worker.terminate();
			cancel?.('Preview closed.');
		},
		request(data, onProgress) {
			return new Promise((resolve, reject) => {
				if (cancel) throw new Error('Wait for the current preview to finish.');
				const timer = globalThis.setTimeout(
					() => {
						worker.terminate();
						cancel('This preview took too long. Reopen the project or try fewer files.');
					},
					data.github ? 120000 : 60000
				);
				const finish = () => {
					globalThis.clearTimeout(timer);
					cancel = undefined;
					worker.onmessage = worker.onerror = null;
				};
				cancel = (message) => {
					finish();
					reject(new Error(message));
				};
				worker.onerror = () =>
					cancel('Could not start the preview. Reload this page and try again.');
				worker.onmessage = ({ data }) => {
					if (data.progress) {
						onProgress?.(data.progress);
						return;
					}
					finish();
					resolve(data);
				};
				try {
					worker.postMessage(data);
				} catch (error) {
					cancel(error.message);
				}
			});
		}
	};
}

// A copied terminal command must never interpolate an arbitrary local or
// remote filename. Fall back to the folder the user is already in.
export function manualCommand(folder, mdx = false) {
	const path = folder && /^(?:[\w-][\w.-]*\/)+$/.test(folder) ? './' + folder.slice(0, -1) : '.';
	return 'npx mark-static import ' + path + (mdx ? ' --static-mdx' : '') + ' --guide';
}

// A browser import can reach its limit after GitHub has resolved a revision.
// Check out that exact commit in a new directory without guessing a branch.
export function checkoutCommand(origin, folder, mdx = false) {
	const project = /^https:\/\/github\.com\/([\w-]+\/[\w-][\w.-]*)(?:[/#]|$)/.exec(origin?.url)?.[1];
	if (!project || !/^[a-f0-9]{40}$/i.test(origin.commit)) return manualCommand(folder, mdx);
	return (
		'git clone --no-checkout https://github.com/' +
		project +
		'.git mark-static-source && cd mark-static-source && git checkout --detach ' +
		origin.commit +
		' && ' +
		manualCommand(folder, mdx)
	);
}
