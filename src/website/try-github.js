import { githubOptions, publicUrl, safePath } from '../lib/import-source.js';
import { included, documentPath } from './try-input.js';

const sha = /^[a-f0-9]{40}$/i;
const MiB = 1024 * 1024;

async function download(request, url, limit, accept) {
	const response = await request(url, {
		redirect: 'error',
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
		headers: { Accept: accept },
		signal: globalThis.AbortSignal.timeout(20000)
	});
	if (!response.ok || !response.body) {
		throw new Error(
			response.status === 403 || response.status === 429
				? 'GitHub request limit reached. Choose a local copy or try again later.'
				: 'Could not open this public GitHub source. Check the URL or choose a local copy.'
		);
	}
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		if ((total += value.length) > limit) {
			await reader.cancel();
			throw new Error('GitHub response exceeds the preview limit. Choose a smaller folder.');
		}
		chunks.push(value);
	}
	return new globalThis.Blob(chunks);
}

// A URL is used only after an explicit preview action. Pin all contents to
// one commit, use fixed hosts and fetch only files within the selected scope.
export async function githubFiles(address, request = globalThis.fetch) {
	if (!publicUrl(address) || new globalThis.URL(address).hostname !== 'github.com')
		throw new Error('Use a public HTTPS GitHub URL.');
	const { project, ref, folder, file } = githubOptions(new globalThis.URL(address));
	const api = 'https://api.github.com/repos/' + project;
	const commit = (
		await (
			await download(
				request,
				api + '/commits/' + encodeURIComponent(ref),
				1024,
				'application/vnd.github.sha'
			)
		).text()
	).trim();
	if (!sha.test(commit)) throw new Error('GitHub did not return a commit for this ref.');
	const root = file ? file.split('/').slice(0, -1).join('/') : folder;
	let id = commit;
	async function list(recursive) {
		const data = await download(
			request,
			api + '/git/trees/' + id + (recursive ? '?recursive=1' : ''),
			8 * MiB,
			'application/vnd.github+json'
		);
		const tree = JSON.parse(await data.text());
		if (tree.truncated || !Array.isArray(tree.tree))
			throw new Error('GitHub returned an incomplete list. Choose a smaller folder.');
		return tree.tree;
	}
	if (root)
		for (const segment of root.split('/')) {
			const entry = (await list(false)).find(
				(e) => e.path === segment && e.type === 'tree' && e.mode === '040000'
			);
			if (!entry || !sha.test(entry.sha))
				throw new Error('GitHub folder not found. Check the branch and path.');
			id = entry.sha;
		}
	const entries = await list(!file);
	const files = [];
	for (const entry of entries) {
		if (entry.type !== 'blob' || entry.mode !== '100644' || !safePath(entry.path)) continue;
		const path = root ? root + '/' + entry.path : entry.path;
		if (file && file !== path) continue;
		if (!included(path) && !documentPath(path)) continue;
		const raw =
			'https://raw.githubusercontent.com/' +
			project +
			'/' +
			commit +
			'/' +
			path.split('/').map(encodeURIComponent).join('/');
		const size = entry.size;
		files.push({
			path: 'project/' + entry.path,
			file: {
				size,
				async arrayBuffer() {
					const source = await download(request, raw, size, '*/*');
					if (source.size !== size) throw new Error('Incomplete file from GitHub. Try again.');
					return source.arrayBuffer();
				}
			}
		});
	}
	if (!files.length)
		throw new Error('No supported files here. Choose a public Markdown file or a folder.');
	return {
		files,
		prefix: folder ? folder + '/' : '',
		label: project + (file || folder ? '/' + (file || folder) : ''),
		explicit: Boolean(file || folder)
	};
}
