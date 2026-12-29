import { actions } from '../../../scripts/link-suggestions.mjs';
import { escapeHtml } from '../markdown/blocks.js';
import { groupTargets, issueSummary, labels } from '../preview.js';

export const selectionFile = 'mark-static-review.js';

function count(n, label) {
	return n + ' ' + label + (n === 1 ? '' : 's');
}

function repeats(n) {
	return n > 1 ? ' × ' + n : '';
}

function key(source, { kind, url }) {
	return JSON.stringify([source, kind === 'repository' ? 'link' : kind, url]);
}

function nextStep(issue, link, base) {
	const suggestion = link?.suggestion;
	const manual = link
		? `<small>Manual repair · <code>--repair-link ${link.id}=destination</code></small>`
		: '';
	if (!suggestion) {
		const kind = /\{[{%][^{}]*[%}]\}/.test(issue.url) ? 'template' : issue.kind;
		return `<div>${escapeHtml(link?.action ?? actions[kind] ?? 'Check the destination in the source.')}</div>${manual}`;
	}
	const { to, href, id, evidence, pageOnly } = suggestion;
	const destination = escapeHtml(base + (href ?? to));
	return `<div class="proposal">
<div id="proposal-${id}"><strong>${pageOnly ? 'Page only' : 'Suggested destination'}</strong> · <a href="${destination}" target="_blank" rel="noopener"><code><bdi>${escapeHtml(to)}</bdi></code></a>
<div>${escapeHtml(evidence)}</div></div>
<label class="controls"><input type="checkbox" name="repair" value="${id}" aria-describedby="proposal-${id}"> ${pageOnly ? 'Use page without section' : 'Include repair'}${issue.count > 1 ? ' for all ' + issue.count + ' occurrences' : ''}</label>
</div>${manual}`;
}

function selection(choices, errors) {
	if (!choices.length) return '';
	const fallbacks = choices.filter((link) => link.suggestion.pageOnly).length;
	const note = fallbacks ? ' · ' + count(fallbacks, 'page-only option') : '';
	return `<h2>${count(choices.length, 'local repair option')}${note}</h2>
<p>Suggested destinations open in a new tab. Each choice covers one target in one source file.${fallbacks ? ' Page-only options discard the missing section.' : ''}</p>
<p class="controls">Download your selection and send the JSON file to the author. Nothing is saved on this site.</p>
<details><summary>How to check selected repairs</summary>
<p>From the project directory, replace <code>./docs</code> with your Markdown folder and keep the same import options.</p>
<code>npx mark-static import ./docs --review-file mark-static-repairs.json --dry-run</code>
<p>Inspect the settings and remaining issues. Use <code>--write</code> in place of <code>--dry-run</code> to create a new config. If you have a config, merge the settings you want by hand.</p>
</details>
<div id="selection" class="controls">
<label>Show <select><option value="all">All issues</option><option value="suggestion">Repair options</option>${errors ? '<option value="error">Build errors</option>' : ''}</select></label>
<output aria-live="polite"></output>
<button type="button" disabled>Download selection</button>
</div>
<script type="module" src="./${selectionFile}"></script>`;
}

// All destinations and advice are readable without JavaScript. Only link to
// published routes and generated markers, never to unresolved URLs.
export function reviewHtml(unresolved, base, siteName, otherWarnings, repairs) {
	const { affected, total } = issueSummary(unresolved);
	let errors = 0;
	for (const page of affected) {
		page.errors = unresolved
			.get(page.route)
			.issues.filter((issue) => issue.severity === 'error').length;
		errors += page.errors;
	}
	affected.sort((a, b) => b.errors - a.errors);
	const byTarget = new Map(repairs.map((link) => [key(link.source, link), link]));
	const choices = repairs.filter((link) => link.suggestion);
	const sections = affected.map((page) => {
		const { issues, review = [] } = unresolved.get(page.route);
		const path = escapeHtml(base + page.route);
		const links = groupTargets(issues).map((issue) => {
			const href = path + '#' + encodeURIComponent(issue.id);
			const label = issue.severity === 'error' ? 'Build error' : 'Warning';
			const link = byTarget.get(key(page.source, issue));
			const classes = issue.severity + (link?.suggestion ? ' suggestion' : '');
			return `<li class="${classes}"><strong>${label}</strong> · <a href="${href}"><code><bdi>${escapeHtml(issue.url)}</bdi></code></a>${repeats(issue.count)}<br>${escapeHtml(issue.reason)}
${nextStep(issue, link, base)}</li>`;
		});
		const content = review.map((item) => {
			const text = [labels[item.kind], item.option, item.target, item.limit]
				.filter(Boolean)
				.join(' ');
			const action = item.kind === 'unavailable-include' ? actions.include : actions[item.kind];
			return `<li><strong>Warning</strong> · <bdi>${escapeHtml(text)}</bdi>${repeats(item.occurrences)}<div>${escapeHtml(action)}</div></li>`;
		});
		return `<section><h2><a href="${path}"><bdi>${escapeHtml(page.source)}</bdi></a> · ${page.count}</h2>
<ul>${[...links, ...content].join('\n')}</ul></section>`;
	});
	if (otherWarnings.length) {
		const items = otherWarnings.map(({ message, kind }) => {
			const action = actions[kind];
			return `<li><bdi>${escapeHtml(message)}</bdi>${action ? '<div>' + escapeHtml(action) + '</div>' : ''}</li>`;
		});
		sections.push(
			`<section><h2>Other warnings · ${items.length}</h2><ul>${items.join('\n')}</ul></section>`
		);
	}

	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Review report · ${escapeHtml(siteName)}</title>
<style>
:root { color-scheme: light dark; font: 1rem/1.55 system-ui, sans-serif; --accent: light-dark(#1746aa, #98beff); --line: color-mix(in srgb, currentColor 20%, transparent); }
body { margin: 2rem auto; padding: 0 1.25rem; max-width: 46rem; overflow-wrap: anywhere; }
a { color: var(--accent); text-underline-offset: .2em; }
:focus-visible { outline: 2px solid currentColor; outline-offset: .2em; }
h1 { margin-bottom: 0; font-size: 1.75rem; }
h2 { font-size: 1.1rem; }
section { border-top: 1px solid var(--line); margin-top: 1.5rem; }
ul { padding: 0; list-style: none; }
li { margin-block: 1.25rem; }
li.error > strong { color: light-dark(#a42a14, #ffae99); }
small { display: block; margin-top: .35rem; }
.proposal { margin-block: .5rem; padding: .6rem 1rem; border-left: .2rem solid var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); }
.controls { display: none; }
.interactive .controls { display: block; }
.interactive #selection { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; background: Canvas; padding-block: .85rem; border-bottom: 1px solid var(--line); }
@media (min-width: 38rem) and (min-height: 28rem) {
  #selection { position: sticky; top: 0; }
  html { scroll-padding-top: 6rem; }
}
summary, button, label { cursor: pointer; }
output { margin-left: auto; }
button, select { font: inherit; border: 1px solid var(--line); border-radius: .4rem; padding: .35rem .7rem; }
button { color: Canvas; background: var(--accent); font-weight: 600; }
button:disabled { opacity: .55; cursor: default; }
input { accent-color: var(--accent); width: 1.1rem; height: 1.1rem; vertical-align: middle; }
.proposal label { padding-block: .4rem; font-weight: 600; }
</style></head>
<body><main>
<a href="${escapeHtml(base)}/">← ${escapeHtml(siteName)}</a>
<h1>Review report</h1>
<p><strong>${count(errors, 'build error')} · ${count(total - errors + otherWarnings.length, 'warning')}</strong></p>
<p>${total ? count(total, 'link or content issue') + ' across ' + count(affected.length, 'page') + '. Select a target to jump to its first occurrence.' : 'No link or content issues found.'}</p>
<p>Run <code>mark-static import --guide</code> to review repairs and <code>mark-static check</code> for all validation results before publishing.</p>
${selection(choices, errors)}
${sections.join('\n')}
</main></body></html>`;
}
