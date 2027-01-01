import { localTarget } from './reader-targets.js';
import { markdown, needsReview } from './try-input.js';

// Work from checked public destinations and names in the folder inventory.
// Never read a sibling file or expand the selection while making suggestions.
export function dependencies(index, folder, stats) {
	const outside = new Set(
		index.paths.filter((path) => !path.startsWith(folder) && !needsReview(path))
	);
	const groups = new Map();
	function add(kind, path, source, count) {
		const directory = path.slice(0, path.lastIndexOf('/') + 1) || '/';
		const key = kind + ' ' + directory;
		if (!groups.has(key))
			groups.set(key, { kind, directory, count: 0, sources: new Set(), paths: new Set() });
		const group = groups.get(key);
		group.count += count;
		group.sources.add(source);
		group.paths.add(path);
	}
	for (const { source, path } of stats.githubLinks ?? []) add('github', path, source, 1);
	for (const { kind, items } of stats.review.problems) {
		if (!['Outside the folder', 'Page missing'].includes(kind)) continue;
		for (const { target, source, count } of items) {
			if (!target || !/^(?:\.\.\/|\/[^/])/.test(target)) continue;
			const path = localTarget(folder + source, target)?.path;
			if (!path || needsReview(path)) continue;
			const stem = path.replace(/\.html?$/i, '');
			const options = markdown.test(path) ? [path] : [stem + '.md', stem + '.markdown'];
			const exact = options.filter((candidate) => outside.has(candidate));
			if (exact.length === 1) add('local', exact[0], source, count);
			else if (target.startsWith('/') && path.includes('/')) add('missing', path, source, count);
		}
	}
	return [...groups.values()]
		.filter((group) => group.kind !== 'missing' || group.paths.size > 1)
		.sort((a, b) => b.count - a.count)
		.map((group) => ({
			...group,
			sources: [...group.sources].sort(),
			paths: [...group.paths].sort(),
			canSelect: group.kind === 'local' && index.paths.length <= 200
		}));
}
