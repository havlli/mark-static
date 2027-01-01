export const reportFile = 'mark-static-review.html';

export const labels = {
	'missing-footnote': 'Missing footnote definition',
	'duplicate-footnote': 'Duplicate footnote definition',
	'unused-footnote': 'Unused footnote definition',
	'empty-footnote': 'Empty footnote',
	'myst-label': 'Ambiguous MyST label',
	'myst-role': 'Unsupported MyST role',
	'myst-directive': 'Unsupported or incomplete MyST directive',
	'myst-reference': 'Unresolved MyST reference',
	'shared-markdown': 'Check shared Markdown source or overrides',
	'empty-article': 'Empty article after rendering',
	'empty-link': 'Markdown link without text or destination',
	'ambiguous-snippet': 'Multiple snippet directories match',
	'unexpanded-snippet': 'Unexpanded snippet directive',
	'incomplete-snippet': 'Empty or altered code snippet',
	'unavailable-include': 'Unavailable include',
	'api-reference': 'Unavailable API reference',
	'api-limit': 'Python API limit exceeded',
	'api-cross-reference': 'Unresolved API cross-reference',
	'api-option': 'Unsupported API option',
	'api-directive': 'Unexpanded API directive',
	'api-fence': 'API directive inside an unclosed code fence',
	'template-call': 'Unexpanded template call',
	'mdx-import': 'MDX import visible in article text'
};

export function issueCount({ issues, review = [] }) {
	return review.reduce((count, item) => count + item.occurrences, issues.length);
}

export function issueSummary(unresolved) {
	const affected = Array.from(unresolved, ([route, entry]) => ({
		route,
		source: entry.source,
		count: issueCount(entry)
	})).sort((a, b) => b.count - a.count);
	const total = affected.reduce((sum, page) => sum + page.count, 0);
	const hasContent = [...unresolved.values()].some((entry) => entry.review?.length);

	return { affected, total, hasContent };
}

export function groupTargets(issues) {
	const grouped = new Map();
	for (const issue of issues) {
		const key = JSON.stringify([issue.reason, issue.url]);
		if (!grouped.has(key)) grouped.set(key, { ...issue, count: 0 });
		grouped.get(key).count++;
	}
	return [...grouped.values()].sort(
		(a, b) => a.severity.localeCompare(b.severity) || b.count - a.count
	);
}
