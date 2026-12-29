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

function nextStep(issue, link, base, option) {
	const suggestion = link?.suggestion;
	const manual = link
		? `<small>Manual repair · <code>--repair-link ${link.id}=destination</code></small>`
		: '';
	if (!suggestion) {
		if (option) return manual;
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

function recoveryAdvice(recovery) {
	if (!recovery) return '';
	if (recovery.unavailable)
		return '<p>Project recovery could not be checked. Run <code>mark-static import ./docs --dry-run</code> to inspect the cause.</p>';
	const notes = [];
	if (recovery.hint) {
		notes.push(`<h2>Recover from the original repository</h2>
<p>${escapeHtml(recovery.hint)}</p>
<code>npx mark-static build ./docs --review --repository ../upstream</code>
<p>Use a trusted checkout of the same release. For nested docs add <code>--repository-path docs/en</code> with the original folder. Review the rebuilt snapshot before selecting fixes. Only the author chooses the checkout.</p>`);
	}
	const recovered = [
		[recovery.examples, 'example file'],
		[recovery.images, 'image'],
		[recovery.documents, 'project document'],
		[recovery.python, 'Python API reference'],
		[recovery.links, 'repository link']
	]
		.filter(([n]) => n)
		.map(([n, name]) => count(n, name));
	if (recovery.matched || recovered.length) {
		notes.push(`<h2>Repository recovery</h2>
<p>${recovered.length ? 'The import found ' + recovered.join(', ') + '.' : 'The documentation matches the supplied checkout.'}
${recovery.links ? 'Open repository links to check whether readers need a running example or the source files.' : ''}
${recovery.matched ? 'Keep the same checkout and repository options when importing.' : 'Keep the original source files available when building.'}</p>`);
	}
	if (recovery.mirror)
		notes.push(
			'<p>For remaining template markers, compare rendered Markdown from the same release with <code>mark-static import ./docs --generated-docs ../rendered --dry-run</code>. Inspect the generated sections before saving.</p>'
		);
	if (recovery.mdxConflict)
		notes.push(
			'<p>The static MDX trial failed. Run <code>mark-static import ./docs --static-mdx --dry-run</code> to inspect the conflict before including these files.</p>'
		);
	return notes.join('\n');
}

function code(value) {
	return '<code><bdi>' + escapeHtml(value) + '</bdi></code>';
}

function describeOption(item, base) {
	const { setting, from, to, source, occurrences, evidence } = item;
	if (setting === 'staticMdx')
		return `<strong>Include MDX as static Markdown</strong>
<div>Include ${count(item.sources.length, 'published MDX file')}. JSX components will not run.</div>
<div>Import trial using default settings · ${count(item.before, 'error')} before · ${count(item.errors, 'error')} and ${count(item.warnings, 'warning')} with MDX</div>
<details><summary>Review included files</summary>${item.sources.map(code).join('<br>')}</details>`;
	if (setting === 'generatedDocs')
		return `<strong>Reconstruct generated sections</strong> · ${code(source)}
<div>${evidence.map(escapeHtml).join(' · ')}</div>
<div>Save a static snapshot for this page. Check its content after rebuilding, especially any interactive examples.</div>`;
	const hosted = setting === 'externalLinks';
	const title = hosted
		? item.hostedApi
			? 'Hosted API reference'
			: 'External link mapping'
		: to === '/'
			? 'Remove a URL prefix'
			: 'Replace a URL prefix';
	const target = hosted
		? `<a href="${escapeHtml(to)}" rel="noopener noreferrer" target="_blank">${code(to)}</a>`
		: code(to);
	const caution = !hosted
		? 'This rule also covers future missing links under this prefix. Check the local pages and sections before saving.'
		: 'Unverified HTTPS destination. Check the page and section before publishing.' +
			(from.endsWith('/*')
				? ' This also forwards future missing paths, queries and fragments under this prefix.'
				: '');
	const examples = (item.examples ?? [])
		.map(
			({ url, href }) =>
				`<div>${code(url)} → <a href="${escapeHtml(base + href)}" target="_blank" rel="noopener">${code(href)}</a></div>`
		)
		.join('');
	return `<strong>${title}</strong> · ${count(occurrences, 'link')}
<div>${code(from)} → ${target}</div>
<div>${escapeHtml(evidence)}. See ${code(source)}.</div>
${examples}<div>${caution}</div>`;
}

function projectOptions(options, local, base) {
	if (!options.length) return '';
	const items = options.map((item) => {
		const covered = (item.links ?? []).flatMap(
			([source, url]) => local.get(JSON.stringify([source, url])) ?? []
		);
		const conflicts = [...new Set(covered)].join(' ');
		return `<li class="project suggestion proposal">
<div id="proposal-${item.id}">${describeOption(item, base)}</div>
<label class="controls"><input type="checkbox" name="repair" value="${item.id}" data-covers="${conflicts}" aria-describedby="proposal-${item.id}"> Include project option</label>
${conflicts ? '<small>Choose this option or the individual repairs it covers.</small>' : ''}
</li>`;
	});
	return `<section><h2>Project options</h2><ul>${items.join('\n')}</ul></section>`;
}

// Offer only folders with multiple distinct page or file paths. A section
// shares its page's path, and the website root covers direct files only.
function websiteFolders(links) {
	const paths = new Set(links.map(({ website }) => website.path.split('#')[0]).filter(Boolean));
	const sizes = new Map();
	for (const path of paths) {
		const add = (folder) => sizes.set(folder, (sizes.get(folder) ?? 0) + 1);
		if (!path.includes('/')) add('/');
		for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
			add(path.slice(0, i + 1));
		}
	}
	// If a single child covers the whole folder, show the more specific name.
	for (const [folder, size] of sizes) {
		const parent = folder.slice(0, folder.lastIndexOf('/', folder.length - 2) + 1);
		if (parent && parent !== folder && sizes.get(parent) === size) sizes.delete(parent);
	}
	return [...sizes]
		.filter(([, size]) => size > 1)
		.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
		.map(([folder, size]) => {
			const name = folder === '/' ? 'Root files only' : escapeHtml(folder);
			return `<option value="${escapeHtml(folder)}">${name} · ${size} paths</option>`;
		})
		.join('');
}

function websiteControls(links) {
	const folders = websiteFolders(links);
	if (!folders) return '';
	return `<fieldset id="website-bulk">
<legend>Approve paths by folder</legend>
<div class="filters">
<label>Folder <select id="website-folder"><option value="">All paths</option>${folders}</select></label>
<label>Minimum uses per path <input id="website-min" type="number" min="1" value="1" required></label>
</div>
<label>Find a path <input id="website-find" type="search" placeholder="Path or URL" autocomplete="off" spellcheck="false"></label>
<label><input id="website-exceptions" type="checkbox"> Show exceptions only</label>
<p>Choose a folder to approve matching sources. Selected local and project repairs take priority and do not count toward the minimum. Edited paths need individual approval.</p>
<p>Exclude a path before approval or uncheck sources afterward. Bulk actions affect only the paths shown here and preserve your exceptions.</p>
<div role="status"><div id="website-counts"></div><div id="website-samples"></div></div>
<button type="button" id="website-approve" aria-describedby="website-counts website-samples" disabled>Approve matching paths</button>
<button type="button" id="website-clear" disabled>Clear bulk approvals</button>
</fieldset>`;
}

function websiteOptions(links, base, byReference) {
	if (!links.length) return '';
	const groups = Map.groupBy(links, ({ website }) =>
		JSON.stringify([website.asset, website.path || website.id])
	);
	const controls = websiteControls(links);
	const items = [];
	for (const members of groups.values()) {
		const { path, asset } = members[0].website;
		const choices = members.map(({ website, kind, source, url, suggestion, occurrences }) => {
			const project = kind !== 'image' && byReference.get(JSON.stringify([source, url]));
			const conflicts = [project?.id, suggestion?.id].filter(Boolean).join(' ');
			const use = kind === 'image' ? 'Embed image' : asset ? 'Link to file' : '';
			const uses = occurrences > 1 ? ` data-uses="${occurrences}"` : '';
			const excluded = controls
				? '<small class="excluded">Excluded from bulk approval</small>'
				: '';
			const covered = conflicts
				? '<small class="covered">Covered by a local or project repair</small>'
				: '';
			return `<label id="website-${website.id}"><input type="checkbox" name="website" value="${website.id}" data-conflicts="${conflicts}"${uses}> ${use} ${code(source)} · ${code(url)}${repeats(occurrences)}${excluded}${covered}</label>`;
		});
		const format = asset === 'image' ? 'Image' : asset?.toUpperCase();
		const label = format
			? format + ' path'
			: path
				? 'Path under this website'
				: 'This link leaves the docs folder. Enter a replacement path.';
		const hint =
			asset === 'image'
				? 'Use an AVIF, GIF, JPEG, PNG, SVG or WebP path without a query or section.'
				: asset
					? 'Use a relative .' + asset + ' path without a query or section.'
					: 'Enter a relative path, optionally with a section. Omit the domain, initial slash and query.';
		items.push(`<li class="proposal suggestion website">
<label>${label} <input type="text" value="${escapeHtml(path)}"${asset ? ' data-asset="' + asset + '"' : ''} spellcheck="false" autocomplete="off"></label>
<a rel="noopener noreferrer" target="_blank"></a><span role="alert" hidden>${hint}</span>
<div>${members.length > 1 ? `<button type="button">Select all ${members.length} sources</button>` : ''}
${controls && path ? '<button type="button" class="exclude">Exclude path</button>' : ''}</div>
${choices.join('\n')}</li>`);
	}
	return `<div id="website" class="controls">
<h2>Trusted website</h2>
<p>Find missing pages, images and files on the original documentation site. Enter its public HTTPS address, including any base path. The report only contacts that site when you open a link.</p>
${links.some(({ kind }) => kind === 'image') ? '<p>Published pages will load selected images from this site when readers visit. No files are copied.</p>' : ''}
<label>Website URL <input id="website-base" type="url" autocomplete="off" spellcheck="false" placeholder="https://docs.example.org/guide/" value="${escapeHtml(base ?? '')}"></label>
<p role="alert" hidden>Use a public HTTPS address without credentials, a port, a query or a section.</p>
<details hidden><summary>Review ${count(groups.size, 'website destination')}</summary>
<p>Check each proposed destination before selecting its sources. Edit paths relative to the website URL. Choose one repair per reference. Changing the website or path clears the affected selections.</p>
${controls}
<ul>${items.join('\n')}</ul>
</details>
</div>`;
}

function selection(choices, errors, projectCount, websites) {
	if (!choices.length && !projectCount && !websites) return '';
	const fallbacks = choices.filter((link) => link.suggestion.pageOnly).length;
	const counts = [
		projectCount && count(projectCount, 'project option'),
		choices.length && count(choices.length, 'local repair option'),
		fallbacks && count(fallbacks, 'page-only option'),
		websites && count(websites, 'website repair option')
	].filter(Boolean);
	return `<h2>Guided recovery</h2>
<p><strong>${counts.join(' · ')}</strong></p>
<p>Check proposed destinations in a new tab.${choices.length ? ' Each local repair covers one target in one file.' : ''}${fallbacks ? ' Page-only options discard the missing section.' : ''}</p>
<p class="controls">Download your selection and send the JSON file to the author. Nothing is saved on this site.</p>
<div id="selection" class="controls">
<label>Show <select><option value="all">All issues</option><option value="suggestion">Repair options</option>${projectCount ? '<option value="project">Project options</option>' : ''}${websites ? '<option value="website">Website options</option>' : ''}${errors ? '<option value="error">Build errors</option>' : ''}</select></label>
<output aria-live="polite"></output>
<button type="button" disabled>Download selection</button>
<a href="#review-steps" id="check-selection" hidden>Check selection</a>
</div>
<details id="review-steps">
<summary>How to check selected repairs</summary>
<p>Save <code>mark-static-repairs.json</code> in the project directory. Replace <code>./docs</code> with your Markdown folder and keep the same repository options. Download again after changing a selection.</p>
${
	websites
		? `<div id="website-command" hidden>
<h3>Verify online before saving</h3>
<p id="website-scope" role="status"></p>
<p>Confirm the website independently. Running this command contacts the selected website from your terminal. It checks responses, exact anchors and file formats without writing a config.</p>
<code class="command" id="verify-command"></code>
<button type="button" class="controls" id="copy-verify">Copy verification command</button>
<p>If a check fails, correct the path in <strong>Website options</strong>, reselect its sources and download again. When ready, replace <code>--dry-run</code> with <code>--write</code> and keep <code>--verify-website</code>. A failed check blocks the entire write.</p>
<h3>Review offline</h3>
<p>This checks local changes only. Website destinations remain unverified.</p>
</div>`
		: ''
}
<code class="command" id="review-command">npx mark-static import ./docs --review-file mark-static-repairs.json --dry-run</code>
<button type="button" class="controls" id="copy-review">Copy offline command</button>
<p id="local-save">Inspect the settings and remaining issues. Use <code>--write</code> in place of <code>--dry-run</code> to create a new config.</p>
<p>If you have a config, merge the settings you want by hand. Run <code>mark-static check</code> before publishing.</p>
</details>
<script type="module" src="./${selectionFile}"></script>`;
}

export function reviewHtml(unresolved, base, siteName, otherWarnings, repairs, recovery) {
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
	const options = recovery?.options ?? [];
	// The importer can also handle legacy HTML outside the docs tree. Only
	// offer its candidates when the same link is missing in this snapshot.
	const candidates = new Map(
		(recovery?.websites ?? []).map((link) => [key(link.source, link), link])
	);
	const websites = [];
	const byReference = new Map();
	for (const item of options)
		for (const entry of item.links ?? []) byReference.set(JSON.stringify(entry), item);
	const local = new Map(
		choices
			.filter((link) => link.kind !== 'image')
			.map((link) => [JSON.stringify([link.source, link.url]), link.suggestion.id])
	);
	const sections = affected.map((page) => {
		const { issues, review = [] } = unresolved.get(page.route);
		const path = escapeHtml(base + page.route);
		const links = groupTargets(issues).map((issue) => {
			const href = path + '#' + encodeURIComponent(issue.id);
			const label = issue.severity === 'error' ? 'Build error' : 'Warning';
			const link = byTarget.get(key(page.source, issue));
			const reference = JSON.stringify([page.source, issue.url]);
			// A single URL may be both a download and an embedded image.
			const target = key(page.source, issue);
			const candidate = candidates.get(target);
			if (candidate) {
				websites.push({ ...candidate, suggestion: link?.suggestion });
				candidates.delete(target);
			}
			const option = issue.kind !== 'image' && byReference.get(reference);
			const project = option
				? `<div><a href="#proposal-${option.id}">Review project option · ${option.setting}</a></div>`
				: '';
			const website = candidate
				? `<a class="controls" href="#website-${candidate.website.id}">Try the trusted website</a>`
				: '';
			const classes = issue.severity + (link?.suggestion || option ? ' suggestion' : '');
			return `<li class="${classes}"><strong>${label}</strong> · <a href="${href}"><code><bdi>${escapeHtml(issue.url)}</bdi></code></a>${repeats(issue.count)}<br>${escapeHtml(issue.reason)}
${project}${nextStep(issue, link, base, option)}${website}</li>`;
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
.interactive .controls:not([hidden]) { display: block; }
.interactive #selection { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; background: Canvas; padding-block: .85rem; border-bottom: 1px solid var(--line); }
@media (min-width: 38rem) and (min-height: 28rem) {
  #selection { position: sticky; top: 0; z-index: 1; }
  html { scroll-padding-top: 8rem; }
}
#review-steps { margin: 1rem 0; }
#review-steps h3 { font-size: 1rem; margin-bottom: .4rem; }
#review-steps .command { display: block; padding: .8rem; background: color-mix(in srgb, currentColor 7%, transparent); user-select: all; }
#review-steps button { margin-top: .5rem; font-size: .9rem; }
#website-scope { font-weight: 600; margin-top: 0; }
summary, button, label { cursor: pointer; }
output { margin-left: auto; }
button, select { font: inherit; border: 1px solid var(--line); border-radius: .4rem; padding: .35rem .7rem; }
button { color: Canvas; background: var(--accent); font-weight: 600; }
label:has(input:disabled), button:disabled { opacity: .55; cursor: default; }
input[type="checkbox"] { accent-color: var(--accent); width: 1.1rem; height: 1.1rem; vertical-align: middle; }
#website { border-top: 1px solid var(--line); margin-top: 1rem; }
#website label { display: block; }
#website-bulk { min-width: 0; margin: 1rem 0; padding: 1rem; border: 1px solid var(--line); border-radius: .5rem; }
#website-bulk legend, #website-counts { font-weight: 600; }
#website-bulk .filters { display: flex; flex-wrap: wrap; gap: .75rem; }
#website-bulk .filters label { flex: 1 1 12rem; min-width: 0; }
#website-bulk .filters label:first-child { flex-grow: 2; }
#website-bulk select { display: block; width: 100%; margin-top: .25rem; padding: .5rem; }
#website-bulk > label, #website-bulk button { margin-top: .75rem; }
#website-clear { color: var(--accent); background: transparent; }
#website-samples { white-space: pre-line; font-size: .9rem; }
.website small { display: none; }
.website input[data-excluded] ~ .excluded, .website:has([aria-invalid="false"]) input:disabled ~ .covered { display: block; }
#website input:not([type="checkbox"]) { display: block; font: inherit; width: 100%; margin-top: .25rem; padding: .5rem; border: 1px solid var(--line); border-radius: .4rem; box-sizing: border-box; }
#website [role="alert"] { color: light-dark(#a42a14, #ffae99); }
.website button { margin-top: .6rem; font-size: .9rem; }
.website .exclude { color: var(--accent); background: transparent; }
#website label:target { outline: 2px solid var(--accent); }
.proposal label { padding-block: .4rem; font-weight: 600; }
.proposal:has(:target) { outline: 2px solid var(--accent); }
</style></head>
<body><main>
<a href="${escapeHtml(base)}/">← ${escapeHtml(siteName)}</a>
<h1>Review report</h1>
<p><strong>${count(errors, 'build error')} · ${count(total - errors + otherWarnings.length, 'warning')}</strong></p>
<p>${total ? count(total, 'link or content issue') + ' across ' + count(affected.length, 'page') + '. Select a target to jump to its first occurrence.' : 'No link or content issues found.'}</p>
<p>Run <code>mark-static import --guide</code> to review repairs and <code>mark-static check</code> for all validation results before publishing.</p>
${recoveryAdvice(recovery)}
${selection(choices, errors, options.length, websites.length)}
${projectOptions(options, local, base)}
${websiteOptions(websites, recovery?.website, byReference)}
${sections.join('\n')}
</main></body></html>`;
}
