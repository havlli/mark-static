import { error } from '@sveltejs/kit';
import html, { unresolved } from 'virtual:mark-static/pages';

// Keep the full diagnostics server-side. Only send the current article's
// targets and a short list of other affected pages, even on large imports.
const affected = Array.from(unresolved, ([route, { source, issues }]) => ({
	route,
	source,
	count: issues.length
})).sort((a, b) => b.count - a.count);
const total = affected.reduce((sum, page) => sum + page.count, 0);

function previewReport(route) {
	const { source, issues = [] } = unresolved.get(route) ?? {};
	const grouped = new Map();
	for (const issue of issues) {
		const key = JSON.stringify([issue.reason, issue.url]);
		if (!grouped.has(key)) grouped.set(key, { ...issue, count: 0 });
		grouped.get(key).count++;
	}
	const targets = [...grouped.values()].sort(
		(a, b) => a.severity.localeCompare(b.severity) || b.count - a.count
	);
	const others = affected.filter((page) => page.route !== route);
	return {
		total,
		source,
		count: issues.length,
		targets: targets.slice(0, 20),
		targetCount: targets.length,
		others: others.slice(0, 10),
		otherCount: others.length
	};
}

export function articleData(page) {
	if (page && !html.has(page.route)) error(404, 'Not Found');
	const data = page ? { page, content: html.get(page.route) } : {};
	if (import.meta.env.DEV && total) data.preview = previewReport(page?.route);
	return data;
}
