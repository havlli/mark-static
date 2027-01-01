import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate';
import { projectPath } from './try-files.js';
import { markdown, maxMetadata, projectFile, projectSettings } from '../lib/reader-project.js';

// This file is deliberately separate from a site ZIP. It contains original
// sources and reviewed routing choices, never a remote URL or authorization.
export async function projectArchive(files, { prefix, legacy, repairs, imagePaths, edited = [] }) {
	const paths = new Set(files.map(([path]) => path));
	const settings = {
		version: 2,
		...(edited.length && { edited }),
		...(imagePaths.size && { imagePaths: [...imagePaths] }),
		prefix,
		legacy: [...legacy].filter(([path]) => markdown.test(path) && paths.has(path)),
		repairs
	};
	if (!projectSettings(settings, (path) => paths.has(path)))
		throw new Error('Review the selected project paths and repairs before exporting.');
	const options = strToU8(JSON.stringify(settings));
	if (options.length > maxMetadata)
		throw new Error('Too many settings to export. Save this project locally.');
	// Keep arbitrary input paths beneath a fixed folder, including names such as constructor.
	const entries = Object.fromEntries(files.map(([path, bytes]) => [projectPath(path), bytes]));
	entries[projectFile] = options;
	const archive = zipSync(entries, { level: 6 });
	if (archive.length > 32 * 1024 * 1024)
		throw new Error('This project exceeds the 32 MB ZIP limit. Save it locally.');
	return new globalThis.Blob([archive], { type: 'application/zip' });
}

// The normal ZIP inventory and size checks still apply to every source.
// Only opt into saved settings when this is a project archive we recognize.
export function archiveSettings(index) {
	if (!index.bytes) return;
	let found = false;
	const invalid = () => {
		throw new Error(
			'Invalid mark-static project settings. Extract the ZIP and open its Markdown folder instead.'
		);
	};
	const options = unzipSync(index.bytes, {
		filter({ name, size, originalSize, compression, attrs }) {
			if (name !== projectFile) return false;
			if (found || attrs >>> 28 === 10 || (compression === 0 ? size : originalSize) > maxMetadata)
				invalid();
			found = true;
			return true;
		}
	})[projectFile];
	if (!found) return;
	let value;
	try {
		value = JSON.parse(strFromU8(options));
	} catch {
		invalid();
	}
	const project = projectSettings(value, (path) => index.items.has(path));
	if (index.prefix !== 'project/' || !project) invalid();
	return project;
}
