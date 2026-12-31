import { websiteBase } from './review-website.js';

// The homepage validates the same source spelling as the CLI. DNS and
// redirect checks still run at download time, inside the CLI only.
const encoder = new globalThis.TextEncoder();

export function publicUrl(value) {
	return (
		websiteBase(value) &&
		!/\.(?:home|lan|corp|localdomain|onion|invalid|test|arpa)$/i.test(
			new globalThis.URL(value).hostname
		)
	);
}

export function safePath(file) {
	return (
		typeof file === 'string' &&
		file.length <= 512 &&
		file.split('/').length <= 24 &&
		file
			.split('/')
			.every(
				(part) =>
					part &&
					!part.startsWith('.') &&
					encoder.encode(part).length <= 180 &&
					!/[\\<>:"|?*#%\p{Cc}\p{Bidi_Control}]|[. ]$/u.test(part) &&
					!/^(?:node_modules|con|aux|nul|prn|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)
			)
	);
}

export function githubOptions(url, values = {}) {
	const [owner, name, tree, branch, ...dir] = url.pathname.slice(1).replace(/\/$/, '').split('/');
	const repo = name?.replace(/\.git$/i, '');
	if (
		!/^[\w-]+$/.test(owner) ||
		!repo ||
		!/^[\w-][\w.-]*$/.test(repo) ||
		(tree && (tree !== 'tree' || !branch))
	)
		throw new Error('Use https://github.com/owner/repo or a /tree/ref/folder URL.');
	if (tree && (values.ref !== undefined || values.path !== undefined))
		throw new Error('Use --ref and --path with the repository URL, without /tree/.');
	const ref = values.ref ?? branch ?? 'HEAD';
	const folder = values.path ?? (dir.length ? dir.join('/') : undefined);
	if (
		ref.length > 200 ||
		!ref.split('/').every((part) => /^[\w-][\w.-]*$/.test(part)) ||
		ref.includes('..') ||
		ref.endsWith('.')
	)
		throw new Error('Expected a branch, tag or commit for --ref.');
	if (folder !== undefined && folder !== '.' && !safePath(folder))
		throw new Error('Expected a safe relative folder for --path.');
	if (values['max-pages'] !== undefined)
		throw new Error('--max-pages is for website imports only.');
	return { project: owner + '/' + repo, ref, folder };
}
