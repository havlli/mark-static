import { websiteBase } from './review-website.js';
import { instructionFile, isDraftSource } from './visibility.js';

export { instructionFile };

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

export const markdownFile = /\.(?:md|markdown)$/i;

export function githubOptions(url, values = {}) {
	const [owner, name, kind, branch, ...dir] = url.pathname.slice(1).replace(/\/$/, '').split('/');
	const repo = name?.replace(/\.git$/i, '');
	if (
		!/^[\w-]+$/.test(owner) ||
		!repo ||
		!/^[\w-][\w.-]*$/.test(repo) ||
		(kind && (!['tree', 'blob'].includes(kind) || !branch))
	)
		throw new Error('Use a GitHub repository, /tree/ref/folder or /blob/ref/file.md URL.');
	if (kind && (values.ref !== undefined || values.path !== undefined))
		throw new Error('Use --ref and --path with a repository URL, without /tree/ or /blob/.');
	const ref = values.ref ?? branch ?? 'HEAD';
	const target = values.path ?? (dir.length ? dir.join('/') : undefined);
	if (
		ref.length > 200 ||
		!ref.split('/').every((part) => /^[\w-][\w.-]*$/.test(part)) ||
		ref.includes('..') ||
		ref.endsWith('.')
	)
		throw new Error('Expected a branch, tag or commit for --ref.');
	if (values['max-pages'] !== undefined)
		throw new Error('--max-pages is for website imports only.');
	if (target && isDraftSource(kind === 'blob' ? target : target + '/'))
		throw new Error('Choose a public GitHub source outside draft folders.');
	if (kind === 'blob') {
		if (
			!safePath(target) ||
			!markdownFile.test(target) ||
			instructionFile.test(target) ||
			url.pathname.endsWith('/')
		)
			throw new Error('Expected a safe public .md or .markdown file on GitHub.');
		return { project: owner + '/' + repo, ref, file: target };
	}
	if (target !== undefined && target !== '.' && !safePath(target))
		throw new Error('Expected a safe relative folder for --path.');
	return { project: owner + '/' + repo, ref, folder: target };
}
