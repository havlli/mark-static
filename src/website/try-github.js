import { githubAddress, githubHeading, githubFileUrl, safePath } from '../lib/import-source.js';
import { included, documentPath, markdown } from './try-input.js';

const sha = /^[a-f0-9]{40}$/i;
const MiB = 1024 * 1024;
export function githubSource(address) {
	const source = githubAddress(address);
	if (source.file && !included(source.file)) throw new Error('Choose a public Markdown file.');
	return source;
}

// A reader link can trigger a request on open. Accept only the exact pinned
// form we generate, never a repository, mutable ref, alternate host or query.
export function readerSource(hash) {
	if (!hash.startsWith('#read=')) return;
	const match = /^#read=([^&#]{1,2048})(?:&heading=([^&#]{1,3072}))?$/.exec(hash);
	try {
		const [, pinned, encoded] = match ?? [];
		const { url, ref, file, project } = githubSource(pinned);
		if (url === pinned && file && sha.test(ref)) {
			const heading = githubHeading(encoded);
			return {
				pinned,
				project,
				file,
				commit: ref,
				heading,
				url: pinned + (heading ? '#' + encodeURIComponent(heading) : '')
			};
		}
	} catch {
		// Never echo untrusted input or send a partial address to the worker.
	}
	return {
		error:
			'This reader link is invalid. Ask the sender to copy a new link from a public GitHub Markdown file.'
	};
}

export function readerLink(source, locationHref) {
	const hash =
		'#read=' +
		source.pinned +
		(source.heading ? '&heading=' + encodeURIComponent(source.heading) : '');
	const parsed = readerSource(hash);
	if (
		parsed.error ||
		parsed.pinned !== source.pinned ||
		parsed.file !== source.file ||
		parsed.commit !== source.commit ||
		parsed.heading !== source.heading
	)
		throw new Error('Only a single public GitHub Markdown file can be shared as a reader link.');
	const url = new globalThis.URL(locationHref);
	if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Open the reader on a website.');
	return url.origin + url.pathname + hash;
}

async function download(request, url, limit, accept, budget) {
	if (budget) budget.signal ??= globalThis.AbortSignal.timeout(20000);
	const response = await request(url, {
		redirect: 'error',
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
		headers: { Accept: accept },
		signal: budget?.signal ?? globalThis.AbortSignal.timeout(20000)
	});
	if (!response.ok || !response.body) {
		throw new Error(
			response.status === 403 || response.status === 429
				? 'GitHub request limit reached. Open the source on GitHub or try again later.'
				: 'Could not open this public GitHub source. Check the URL or choose a local copy.'
		);
	}
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		if (budget) budget.bytes -= value.length;
		if ((total += value.length) > limit || budget?.bytes < 0) {
			await reader.cancel();
			throw new Error('GitHub response exceeds the preview limit. Choose a smaller folder.');
		}
		chunks.push(value);
	}
	return new globalThis.Blob(chunks);
}

function regular(entry) {
	return entry?.type === 'blob' && entry.mode === '100644';
}

function directory(entry) {
	return entry?.type === 'tree' && entry.mode === '040000' && sha.test(entry.sha);
}

// Pin contents to one commit. A reader can check other names in the Git
// tree, but only selected files and referenced images can supply bytes.
export async function githubFiles(address, request = globalThis.fetch) {
	const { project, ref, folder, file, heading, url } = githubSource(address);
	const api = 'https://api.github.com/repos/' + project;
	let commit = ref;
	if (!sha.test(ref)) {
		const data = await download(
			request,
			api + '/commits/' + encodeURIComponent(ref),
			1024,
			'application/vnd.github.sha'
		);
		commit = (await data.text()).trim();
		if (!sha.test(commit)) throw new Error('GitHub did not return a commit for this ref.');
	}
	const root = file ? file.split('/').slice(0, -1).join('/') : folder;
	const directories = new Map();
	// Bound optional lookups separately from the selected document. Share
	// a byte limit and timeout even across concurrent directory requests.
	const treeBudget = { count: 16, bytes: 8 * MiB };
	async function list(id, recursive, extra = false) {
		if (extra && (treeBudget.count-- <= 0 || treeBudget.bytes <= 0)) return [];
		const data = await download(
			request,
			api + '/git/trees/' + id + (recursive ? '?recursive=1' : ''),
			8 * MiB,
			'application/vnd.github+json',
			extra ? treeBudget : undefined
		);
		const tree = JSON.parse(await data.text());
		if (tree.truncated || !Array.isArray(tree.tree))
			throw new Error('GitHub returned an incomplete list. Choose a smaller folder.');
		return tree.tree;
	}
	// Cache the promise too. Hundreds of links into the same sibling
	// manual should cost one listing, including when that listing fails.
	function children(id, extra) {
		if (!directories.has(id))
			directories.set(
				id,
				list(id, false, extra).then((entries) => new Map(entries.map((e) => [e.path, e])))
			);
		return directories.get(id);
	}
	async function descend(parts, extra) {
		let id = commit;
		for (const segment of parts) {
			const entry = (await children(id, extra)).get(segment);
			if (!directory(entry)) return;
			id = entry.sha;
		}
		return id;
	}
	function rawFile(path, size, budget) {
		const raw =
			'https://raw.githubusercontent.com/' +
			project +
			'/' +
			commit +
			'/' +
			path.split('/').map(encodeURIComponent).join('/');
		return {
			size,
			async arrayBuffer() {
				const source = await download(request, raw, size, '*/*', budget);
				if (source.size !== size) throw new Error('Incomplete file from GitHub. Try again.');
				return source.arrayBuffer();
			}
		};
	}
	const id = await descend(root ? root.split('/') : [], false);
	if (!id) throw new Error('GitHub folder not found. Check the branch and path.');
	const entries = file
		? await children(id, false)
		: new Map((await list(id, true)).map((e) => [e.path, e]));
	const prefix = root ? root + '/' : '';
	const files = [];
	for (const entry of entries.values()) {
		if (!regular(entry) || !safePath(entry.path)) continue;
		const path = prefix + entry.path;
		if (file && file !== path) continue;
		if (!included(path) && !documentPath(path)) continue;
		files.push({ path: 'project/' + entry.path, file: rawFile(path, entry.size) });
	}
	if (!files.length)
		throw new Error('No supported files here. Choose a public Markdown file or a folder.');

	async function lookup(path) {
		if (!safePath(path) || !included(path, true)) return;
		if (!file && path.startsWith(prefix)) return entries.get(path.slice(prefix.length));
		const parts = path.split('/');
		const name = parts.pop();
		const id = await descend(parts, true);
		if (id) return (await children(id, true)).get(name);
	}
	const imageBudget = { count: 32, bytes: 32 * MiB - files[0].file.size };
	const repository = {
		async kind(path) {
			const entry = await lookup(path);
			if (regular(entry)) return 'blob';
			if (directory(entry)) return 'tree';
			if (entry) return false;
		},
		async image(path) {
			if (!file || !included(path) || markdown.test(path)) return;
			const entry = await lookup(path);
			if (!regular(entry)) return;
			const { size } = entry;
			if (!Number.isSafeInteger(size) || size <= 0 || size > 8 * MiB) return;
			if (imageBudget.count <= 0 || imageBudget.bytes < size) return;
			imageBudget.count--;
			return new Uint8Array(await rawFile(path, size, imageBudget).arrayBuffer());
		}
	};
	return {
		files,
		repository,
		source: {
			url,
			commit,
			file,
			heading,
			pinned: file ? githubFileUrl(project, commit, file) : undefined
		},
		prefix: folder ? folder + '/' : '',
		label: project + (file || folder ? '/' + (file || folder) : ''),
		explicit: Boolean(file || folder)
	};
}
