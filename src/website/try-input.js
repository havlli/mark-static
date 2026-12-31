// Capture paths before passing Files to a worker. webkitRelativePath isn't
// preserved by all structured-clone implementations.
const ignored = /^(?:node_modules|__MACOSX|_?drafts?|dist|build|coverage|vendor)$/i;
const supported = /\.(?:md|markdown|png|jpe?g|gif|webp|svg)$/i;
export const markdown = /\.(?:md|markdown)$/i;

export function checkCount(count) {
	if (count > 30000)
		throw new Error(
			'Choose a folder or ZIP with up to 30,000 entries, or run npx mark-static dev in your project.'
		);
}

export function included(path, directory = false) {
	return (
		path.length <= 512 &&
		(directory || supported.test(path)) &&
		!/(?:^|[/.])_?drafts?\.(?:md|markdown)$/i.test(path) &&
		!/[\\:\p{Cc}\p{Cf}]/u.test(path) &&
		path
			.split('/')
			.every(
				(part, depth) =>
					depth < 32 && part && part.length <= 255 && !part.startsWith('.') && !ignored.test(part)
			)
	);
}

// Retain names of omitted documentation for local review. No contents from
// these entries are read or passed to the renderer.
export function documentPath(path) {
	return (
		/(?:\.(?:mdx?|markdown|rst|adoc|asciidoc)|(?:^|\/)book\.toml)$/i.test(path) &&
		path.length <= 512 &&
		!/[\\:\p{Cc}\p{Cf}]/u.test(path) &&
		path
			.split('/')
			.every(
				(part, depth) =>
					depth < 32 &&
					part &&
					part.length <= 255 &&
					!part.startsWith('.') &&
					!/^(?:node_modules|__MACOSX|dist|build|coverage|vendor)$/i.test(part)
			)
	);
}

export function selectedFiles(files) {
	checkCount(files.length);
	return Array.from(files, (file) => ({ path: file.webkitRelativePath || file.name, file }));
}

// DataTransfer is readable only during the drop event. Acquire every handle
// before awaiting the first read, including for a mixed file/folder drop.
export async function droppedFiles(transfer) {
	const entries = Array.from(transfer.items ?? [], (item) => item.webkitGetAsEntry?.());
	if (!entries.length || entries.some((entry) => !entry)) return selectedFiles(transfer.files);

	const files = [];
	let count = 0;
	async function visit(entry, prefix) {
		checkCount(++count);
		const path = prefix + entry.name;
		if (entry.isDirectory) {
			if (!included(path, true)) return;
			const reader = entry.createReader();
			while (true) {
				const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
				if (!batch.length) break;
				for (const child of batch) await visit(child, path + '/');
			}
		} else if (
			entry.isFile &&
			(included(path) || documentPath(path) || (!prefix && /\.zip$/i.test(path)))
		) {
			const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
			files.push({ path, file });
		}
	}
	for (const entry of entries) await visit(entry, '');
	return files;
}
