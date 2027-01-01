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

const displayOption =
	/^(?:(?:raw|plain)=(?:true|false|0|1)|short_path=[a-f0-9]{7,40}|tab=readme-ov-file|ref_type=(?:heads|tags))$/;
const anchor = /^(?:@[\w.-]+\/)?[\p{L}\p{M}\p{N}_.:-]+$/u;

export function githubHeading(value) {
	if (!value) return;
	let heading;
	try {
		heading = decodeURIComponent(value);
	} catch {
		throw new Error('Copy the complete GitHub heading link.');
	}
	if (heading.length > 256 || !anchor.test(heading))
		throw new Error('Use a GitHub heading link without extra parameters.');
	return heading;
}

export function githubFileUrl(project, ref, file) {
	return `https://github.com/${project}/blob/${ref}/${file.replaceAll(' ', '%20')}`;
}

// Check the original spelling before URL parsing can erase credentials, ports,
// encoded separators or dot segments. Only %20 is decoded in a file path.
export function githubAddress(address, values) {
	const match =
		typeof address === 'string' &&
		address.length <= 2048 &&
		/^https:\/\/(github\.com|raw\.githubusercontent\.com)\/([^?#]+)(?:\?([^#]*))?(?:#(.*))?$/i.exec(
			address
		);
	if (
		!match ||
		!publicUrl('https://github.com/' + match[2].replaceAll('%20', '_')) ||
		(match[3] && !match[3].split('&').every((option) => displayOption.test(option)))
	)
		throw new Error('Use a public HTTPS GitHub URL without credentials or private parameters.');
	const [, host, path, , hash] = match;
	const heading = githubHeading(hash);
	const [owner, name, ...parts] = path.split('/');
	if (host.toLowerCase() === 'raw.githubusercontent.com' || parts[0] === 'raw') {
		if (host.toLowerCase() === 'github.com') parts.shift();
		if (parts[0] === 'refs' && ['heads', 'tags'].includes(parts[1])) parts.splice(0, 2);
		parts.unshift('blob');
	}
	const pathname = '/' + [owner, name, ...parts].join('/').replaceAll('%20', ' ');
	const options = githubOptions({ pathname }, values);
	const { project, ref, file } = options;
	const url = file ? githubFileUrl(project, ref, file) : 'https://github.com/' + path;
	return { ...options, heading, url: url + (heading ? '#' + encodeURIComponent(heading) : '') };
}
