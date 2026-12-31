import { initialScope, inspectFiles, readFiles, siteZip, snapshotFiles } from './try-files.js';
import { buildSite, legacyLinks } from './try-site.js';
import { githubFiles } from './try-github.js';
import css from './try-reader.css?raw';
import script from './try-reader.js?raw';

// One worker per project. Keep the unfiltered file list for switching manuals,
// but only the active collection can be rendered, saved or published.
let index, collection, current, previous;
globalThis.onmessage = async ({ data }) => {
	let { files, folder, excluded = [], github, saved, legacy } = data;
	try {
		if (data.save) {
			const snapshot = await snapshotFiles(collection, current);
			globalThis.postMessage({
				snapshot,
				legacy: previous,
				prefix: current.folder || collection.prefix
			});
			return;
		}
		if (github || files) {
			const remote = github && (await githubFiles(github));
			index = await inspectFiles(remote ? remote.files : files);
			if (remote) {
				index.label = remote.label;
				index.prefix = remote.prefix;
			}
			if (saved) index.prefix = saved.prefix ?? '';
			if (saved || remote?.explicit) folder = '';
			else {
				const scope = initialScope(index);
				if (scope.choices) {
					globalThis.postMessage({ choices: scope.choices, folders: index.folders });
					return;
				}
				folder = scope.folder;
				excluded = scope.excluded ?? [];
			}
			previous = saved?.legacy;
		}
		const links = legacy
			? await legacyLinks(legacy)
			: current && current.folder !== folder
				? undefined
				: previous;
		const next = folder === current?.folder ? collection : await readFiles(index, folder);
		const { label, skipped, omitted } = next;
		const paths = next.docs.map(({ path }) => path).sort();
		if (current && paths.every((path) => excluded.includes(path))) {
			globalThis.postMessage({ choosePages: paths, folder });
			return;
		}
		const { html, ...stats } = await buildSite(next, folder, css, script, excluded, links);
		const preview = new globalThis.Blob([html], { type: 'text/html;charset=utf-8' });
		const zip = new globalThis.Blob([siteZip(html)], { type: 'application/zip' });
		current = { folder, ...stats };
		collection = next;
		previous = links;
		globalThis.postMessage({
			preview,
			zip,
			label,
			folders: index.folders,
			folder,
			skipped,
			omitted,
			paths,
			excluded,
			outside: index.paths.filter((path) => !path.startsWith(folder)).length,
			...stats
		});
	} catch (error) {
		globalThis.postMessage({ error: error.message, folder, folders: index?.folders });
	}
};
