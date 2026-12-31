import { error } from '@sveltejs/kit';
import html, { unresolved, importIssue } from 'virtual:mark-static/pages';
import { issueCount, issueSummary, groupTargets } from '../preview.js';

// Each article only needs its own targets and a short list of other affected pages.
const { affected, total, hasContent } = issueSummary(unresolved);

function previewReport(route) {
	const entry = unresolved.get(route) ?? { issues: [] };
	const { source, issues, review = [] } = entry;
	const targets = groupTargets(issues);
	const others = affected.filter((page) => page.route !== route);
	return {
		total,
		importIssue,
		source,
		count: issueCount(entry),
		hasContent,
		review: review.slice(0, 20),
		reviewCount: review.length,
		targets: targets.slice(0, 20),
		targetCount: targets.length,
		others: others.slice(0, 10),
		otherCount: others.length
	};
}

export function articleData(page) {
	if (page && !html.has(page.route)) error(404, 'Not Found');
	const data = page ? { page, content: html.get(page.route) } : {};
	if (import.meta.env.MARK_STATIC_REVIEW || (import.meta.env.DEV && (total || importIssue)))
		data.preview = previewReport(page?.route);
	return data;
}
