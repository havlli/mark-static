import { escapeHtml } from '../markdown/blocks.js';
import { groupTargets, issueSummary, labels } from '../preview.js';

function count(n, label) {
	return n + ' ' + label + (n === 1 ? '' : 's');
}

function repeats(n) {
	return n > 1 ? ' × ' + n : '';
}

// This is a separate, script-free file. No report payload is added to the
// search index or repeated on every article. Only link to published routes
// and generated markers, never to the original unresolved destinations.
export function reviewHtml(unresolved, base, siteName, otherWarnings) {
	const { affected, total } = issueSummary(unresolved);
	const sections = affected.map((page) => {
		const { issues, review = [] } = unresolved.get(page.route);
		const path = escapeHtml(base + page.route);
		const links = groupTargets(issues).map((issue) => {
			const href = path + '#' + encodeURIComponent(issue.id);
			const label = issue.severity === 'error' ? 'Build error' : 'Warning';
			return `<li><strong>${label}</strong> · <a href="${href}"><code><bdi>${escapeHtml(issue.url)}</bdi></code></a>${repeats(issue.count)}<br>${escapeHtml(issue.reason)}</li>`;
		});
		const content = review.map((item) => {
			const text = [labels[item.kind], item.option, item.target, item.limit]
				.filter(Boolean)
				.join(' ');
			return `<li><strong>Warning</strong> · <bdi>${escapeHtml(text)}</bdi>${repeats(item.occurrences)}</li>`;
		});
		return `<section><h2><a href="${path}"><bdi>${escapeHtml(page.source)}</bdi></a> · ${page.count}</h2>
<ul>${[...links, ...content].join('\n')}</ul></section>`;
	});
	if (otherWarnings.length) {
		const items = otherWarnings.map((message) => `<li><bdi>${escapeHtml(message)}</bdi></li>`);
		sections.push(
			`<section><h2>Other warnings · ${items.length}</h2><ul>${items.join('\n')}</ul></section>`
		);
	}

	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Review report · ${escapeHtml(siteName)}</title>
<style>
:root { color-scheme: light dark; font: 1rem/1.55 system-ui, sans-serif; }
body { margin: 2rem auto; padding: 0 1.25rem; max-width: 46rem; overflow-wrap: anywhere; }
a { color: light-dark(#1746aa, #98beff); text-underline-offset: .2em; }
a:focus-visible { outline: 2px solid currentColor; outline-offset: .2em; }
h1 { margin-bottom: 0; font-size: 1.75rem; }
h2 { font-size: 1.1rem; }
section { border-top: 1px solid color-mix(in srgb, currentColor 20%, transparent); margin-top: 1.5rem; }
ul { padding-left: 1.3rem; }
li { margin-block: .7rem; }
</style></head>
<body><main>
<a href="${escapeHtml(base)}/">← ${escapeHtml(siteName)}</a>
<h1>Review report</h1>
<p>${total ? count(total, 'link or content issue') + ' across ' + count(affected.length, 'page') + '. Select a target to jump to its first occurrence.' : 'No link or content issues found.'}</p>
<p>Run <code>mark-static import --guide</code> to review repairs and <code>mark-static check</code> for all validation results before publishing.</p>
${sections.join('\n')}
</main></body></html>`;
}
