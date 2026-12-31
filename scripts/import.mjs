import fs from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { compileDocs } from './compile-docs.mjs';
import { commonJSConfig, detectImport, relativeDir } from './detect-import.mjs';
import { siblingDocuments } from './sibling-docs.mjs';
import { collectReferences, localRepairs } from './automatic-repairs.mjs';
import { suggestExternalLinks } from './external-link-suggestions.mjs';
import { planGeneratedDocs } from './generated-docs.mjs';
import { omittedPages, planMigration, printMigration, readSitemap } from './migration-report.mjs';
import { count, guideLinks, line, printLinkReport, replayFlags } from './guide-links.mjs';
import { individualLinks, sourceAnchors } from './link-suggestions.mjs';
import { repairHeadings } from './heading-repairs.mjs';
import { changelogLink } from './historical-references.mjs';
import {
	applyLinkRepairs,
	applyRepairs,
	groupIssues,
	linkRepairGroups,
	suggestRepairs,
	suggestUrlPrefixes
} from './import-repairs.mjs';
import {
	detectRepository,
	recoveryReport,
	repositoryHint,
	repositoryFlags
} from './repository-recovery.mjs';
import { configSource, resolveContent, resolveRepositoryContent } from './project.mjs';
import {
	readReview,
	reviewRecovery,
	reviewedWebsiteLinks,
	trustedWebsite
} from './review-recovery.mjs';
import { apiReview, verifyWebsite } from './verify-api.mjs';
import { importWarning } from '../src/lib/server/import-report.js';
import { websiteScope } from '../src/lib/review-website.js';

const filename = 'markstatic.config.js';

// Always reconstruct local destinations from current renderer proposals.
function reviewedLinksById(links, ids) {
	const choices = new Map(
		links.filter((link) => link.suggestion).map((link) => [link.suggestion.id, link])
	);
	return ids.map((id) => {
		const link = choices.get(id);
		if (!link)
			throw new Error(
				'Unknown, stale or duplicate review repair ' +
					id +
					'. Rebuild the review site and select repairs again.'
			);
		choices.delete(id);
		return link.id + '=' + link.suggestion.to;
	});
}

// Keep only the unresolved links from the latest pass. A redirect or a
// repository mapping discovered on the first pass may already fix a link.
async function validateImport(options) {
	const { evidence, hooks } = collectReferences(options.onPage);
	const diagnostics = [];
	const cache = { documents: new Map(), directories: new Map(), rendered: new Map() };
	const compiled = await compileDocs(
		{
			...options,
			...hooks,
			onDiagnostic: (diagnostic) => diagnostics.push(diagnostic)
		},
		cache
	);
	return {
		...compiled,
		...evidence,
		omittedPages: compiled.manifest.singleFile
			? []
			: omittedPages(options.contentDir, cache, evidence.pages),
		diagnostics,
		prefixes: suggestUrlPrefixes(evidence.missing, options.siblings?.conflicts)
	};
}

// A single file may sit beside an entire checkout. Keep the same scope as
// check and build, without inferring any folder, repository or repair rules.
async function planSingleFile(root, content, values) {
	for (const [option, value] of Object.entries(values)) {
		if (['write', 'dry-run', 'json'].includes(option) || (Array.isArray(value) && !value.length))
			continue;
		throw new Error('Use a Markdown directory with --' + option + '.');
	}
	const config = { content: { dir: relativeDir(root, content) } };
	const options = {
		rootDir: root,
		contentDir: content,
		config: { ...config, singleFile: true },
		includeDrafts: false,
		staticRoot: path.resolve(import.meta.dirname, '../static')
	};
	const compiled = await validateImport(options);
	const anchors = sourceAnchors(compiled);
	const migration = await planMigration(options, compiled, new Map());
	return {
		config,
		frameworks: [],
		pages: compiled.manifest.pages.length,
		migration: migration.report(compiled),
		mdxFiles: 0,
		apiRepairs: [],
		generatedRepairs: [],
		headingRepairs: [],
		imageRepairs: [],
		contentIssues: compiled.contentIssues,
		externalLinkSuggestions: [],
		unresolvedLinks: individualLinks(path.dirname(content), compiled, anchors),
		linkRepairGroups: [],
		repairSuggestions: [],
		appliedRepairs: [],
		issueGroups: groupIssues(compiled.diagnostics, anchors),
		notes: [],
		errors: compiled.errors,
		warnings: compiled.warnings
	};
}

export async function planImport(
	root,
	content,
	staticMdx = false,
	acceptExternalLinks = false,
	mirror,
	repairIds = [],
	repository,
	reviewApi = apiReview(),
	{
		sitemap,
		acceptRedirects,
		linkRepairs = [],
		groupRepairs = [],
		reviewIds = [],
		recovery,
		website,
		websiteBase,
		checkWebsite,
		onWebsiteBatch,
		onManifest
	} = {}
) {
	const detected = detectRepository(content, repository);
	const { config, frameworks, repositoryRoot, homepage, major, packages } = detected;
	if (mirror) {
		for (const [name, version] of detectImport(mirror).packages) {
			if (packages.has(name) && packages.get(name) !== version)
				throw new Error(
					'Use generated Markdown from the same release of ' +
						name +
						' as the source (' +
						packages.get(name) +
						').'
				);
		}
	}
	config.content = { dir: relativeDir(root, content) };
	const notes = new Set();
	if (staticMdx) config.staticMdx = true;
	const hosted = new Set();
	const options = {
		siblings: siblingDocuments(detected),
		importProject: detected,
		rootDir: root,
		contentDir: content,
		config,
		includeDrafts: false,
		staticRoot: path.resolve(import.meta.dirname, '../static')
	};
	// Collect evidence from the renderer, so code fences, drafts, removed HTML
	// and links that already resolve cannot generate configuration.
	let compiled = await validateImport({
		...options,
		onPage({ resources }) {
			for (const { key, url, myst } of resources) {
				if (myst) continue;
				if (key === 'href' && /^https:\/\//i.test(url)) hosted.add(url);
			}
		}
	});
	const initialIssues = { errors: compiled.errors.length, warnings: compiled.warnings.length };
	if (compiled.snippetRoots)
		config.includeRoots = { ...config.includeRoots, ...compiled.snippetRoots };
	if (compiled.sharedMarkdown) {
		config.sharedMarkdown = compiled.sharedMarkdown;
		notes.add(
			'Review sharedMarkdown before publishing. Reimport to refresh shared articles from outside the documentation folder.'
		);
	}
	const mdxFiles = compiled.stats.mdxFiles ?? 0;
	if (staticMdx) recovery?.mdx(compiled);
	if (config.repositoryIncludes) {
		const documents = config.repositoryIncludes;
		documents.files = documents.files.filter((name) => compiled.repositoryFiles.has(name));
		if (!documents.files.length) delete config.repositoryIncludes;
		else
			notes.add(
				'Review repositoryIncludes before publishing documents from ' +
					documents.dir +
					' (' +
					documents.files.join(', ') +
					').'
			);
	}
	if (config.includeRoots) {
		for (const prefix of Object.keys(config.includeRoots))
			if (!compiled.includePrefixes.has(prefix)) delete config.includeRoots[prefix];
		if (!Object.keys(config.includeRoots).length) delete config.includeRoots;
		else
			notes.add(
				'Review includeRoots before publishing code from ' +
					Object.values(config.includeRoots).join(', ') +
					'.'
			);
	}
	if (config.siblingAssets) {
		if (!compiled.siblingImages.size) delete config.siblingAssets;
		else notes.add('Review referenced images from ' + config.siblingAssets + ' before publishing.');
	}
	if (!staticMdx && mdxFiles)
		notes.add(
			`Skipped ${count(mdxFiles, 'MDX file')}. Use --static-mdx to include MDX as static Markdown.`
		);
	const { settings, roots, redirects } = localRepairs(content, detected, compiled, notes);
	Object.assign(config, settings);
	const generated = await planGeneratedDocs(content, mirror, compiled, notes, redirects);
	const generatedRepairs = recovery?.generated(generated, compiled) ?? generated.generatedRepairs;
	if (generatedRepairs.length) config.generatedDocs = generated.generatedDocs;

	// Report exactly what check will see after saving. Keep the rest of the
	// plan usable if an upstream redirect would overwrite a generated path.
	if (Object.keys(settings).length || generatedRepairs.length) {
		try {
			compiled = await validateImport(options);
		} catch (error) {
			if (!config.redirects || !error.message.startsWith('Redirect conflicts')) throw error;
			notes.add(error.message + '. Omitted redirect_from mappings. Review redirects manually.');
			delete config.redirects;
			compiled = await validateImport(options);
		}
	}
	// As with frontmatter redirects, recheck the selected paths before
	// proposing any other repairs for links they may have resolved.
	const migration = await planMigration(options, compiled, redirects, sitemap);
	if (acceptRedirects && migration.proposals.length) {
		config.redirects = { ...config.redirects, ...Object.fromEntries(migration.proposals) };
		compiled = await validateImport(options);
	}
	const headingRepairs = repairHeadings(content, compiled);
	if (headingRepairs.length) {
		config.fragmentAliases = Object.fromEntries(headingRepairs.map(({ from, to }) => [from, to]));
		compiled = await validateImport(options);
	}
	async function reviewedLinks(compiled, messages) {
		const external = suggestExternalLinks(
			content,
			homepage,
			hosted,
			compiled.missing,
			config.repositoryLinks,
			compiled.fragments,
			{
				pages: compiled.pages,
				frameworks,
				homepageConflict: detected.homepageConflict,
				major,
				site: config.site,
				releases: await changelogLink(repositoryRoot, config.site, compiled.missing).catch(
					() => undefined
				)
			}
		);
		// Prefer a confirmed local path over a proposed external mount.
		// Accepting all HTTPS suggestions must never also opt into local rules.
		const available = external.filter(
			({ pattern }) =>
				!compiled.prefixes.some(({ from, matches }) =>
					pattern.endsWith('/*')
						? from.startsWith('/' + pattern.slice(0, -1))
						: matches.some(({ url }) => url === '/' + pattern)
				)
		);
		return reviewApi(available, messages);
	}
	let externalLinkSuggestions = await reviewedLinks(compiled, notes);
	let anchors = sourceAnchors(compiled);
	const suggestions = suggestRepairs(content, compiled, externalLinkSuggestions, roots, anchors);
	const reviewed = recovery?.mappings(compiled, suggestions, externalLinkSuggestions) ?? [];
	const repairs = applyRepairs(
		config,
		suggestions,
		[...repairIds, ...reviewed],
		acceptExternalLinks
	);
	if (repairs.appliedRepairs.length) {
		repairs.beforeRepairs = { errors: compiled.errors.length, warnings: compiled.warnings.length };
		compiled = await validateImport(options);
		anchors = sourceAnchors(compiled);
	}
	let unresolvedLinks = individualLinks(content, compiled, anchors, websiteBase);
	let websiteVerification;
	const selectedWebsite = reviewedWebsiteLinks(unresolvedLinks, website, websiteBase);
	if (selectedWebsite.length)
		linkRepairs = [...selectedWebsite.map(({ id, to }) => id + '=' + to), ...linkRepairs];
	if (reviewIds.length)
		linkRepairs = [...reviewedLinksById(unresolvedLinks, reviewIds), ...linkRepairs];
	if (linkRepairs.length || groupRepairs.length) {
		repairs.beforeRepairs ??= {
			errors: compiled.errors.length,
			warnings: compiled.warnings.length
		};
		repairs.appliedRepairs.push(
			...applyLinkRepairs(config, unresolvedLinks, linkRepairs, groupRepairs)
		);
		compiled = await validateImport(options);
		anchors = sourceAnchors(compiled);
		unresolvedLinks = individualLinks(content, compiled, anchors, websiteBase);
		if (selectedWebsite.length) {
			websiteVerification = checkWebsite
				? await verifyWebsite(selectedWebsite, websiteBase, onWebsiteBatch)
				: {
						...websiteScope(selectedWebsite.map(({ to }) => to)),
						selections: selectedWebsite.length,
						verified: 0,
						status: 'unverified',
						failures: []
					};
			const ids = new Set(selectedWebsite.map(({ id }) => id));
			for (const repair of repairs.appliedRepairs) {
				if (repair.setting !== 'linkRepairs' || !ids.has(repair.id)) continue;
				repair.verified = !!checkWebsite;
				repair.evidence = checkWebsite
					? 'Checked website destination and applicable anchor or file format'
					: 'Selected website destination (unverified)';
			}
			if (repairs.appliedRepairs.some((r) => r.kind === 'image' && ids.has(r.id)))
				notes.add(
					'Readers will load selected images from the trusted website. Keep the original site available.'
				);
		}
		// An individual override may have resolved the last occurrence of a
		// broader suggestion. Keep only choices that still apply and can be replayed.
		const pending = new Set(repairs.repairSuggestions.map(({ id }) => id));
		const remaining = externalLinkSuggestions.length
			? await reviewedLinks(compiled, new Set())
			: [];
		repairs.repairSuggestions = suggestRepairs(content, compiled, remaining, roots, anchors).filter(
			({ id }) => pending.has(id)
		);
		const shown = new Map(
			[...repairs.appliedRepairs, ...repairs.repairSuggestions]
				.filter(({ setting }) => setting === 'externalLinks')
				.map((item) => [item.from, item])
		);
		externalLinkSuggestions = externalLinkSuggestions
			.filter(({ pattern }) => shown.has(pattern))
			.map((item) => ({ ...item, occurrences: shown.get(item.pattern).occurrences }));
	}
	if (config.imageRoot)
		notes.add(
			'Review imageRoot before publishing. The site will use referenced images from ' +
				config.imageRoot +
				'.'
		);
	else if (roots.length > 1)
		notes.add(
			'Several directories match missing images. Choose one imageRoot from ' +
				roots.join(', ') +
				'.'
		);
	for (const { target } of compiled.fragments) {
		if (compiled.pages.get(target).generatedSections)
			notes.add(
				target +
					' contains an autogenerated section marker. Check the generated Markdown for missing headings.'
			);
	}
	const needsMirror =
		!mirror && [...compiled.pages.values()].some((page) => page.generatedSections);
	if (needsMirror)
		notes.add(
			'Use --generated-docs <directory> to fill template markers from matching generated Markdown.'
		);
	const apiRepairs = [];
	const referencedPackages = compiled.apiPackages;
	for (const { source, apiReferences } of compiled.pages.values()) {
		for (const { target, via, missing, unsupported } of apiReferences) {
			if (!via) continue;
			apiRepairs.push({
				source,
				target,
				via,
				...(missing && { missing }),
				...(unsupported && { unsupported })
			});
			if (via === 'python') referencedPackages.add(target.split('.')[0]);
		}
	}
	if (config.pythonPackages) {
		// Keep the detected root even when the only directive exceeded a
		// limit. A saved import should report the same cause as the preview.
		for (const { kind, target } of compiled.contentIssues)
			if (kind === 'api-limit') referencedPackages.add(target.split('.')[0]);
		for (const name of Object.keys(config.pythonPackages))
			if (!referencedPackages.has(name)) delete config.pythonPackages[name];
		if (!Object.keys(config.pythonPackages).length) delete config.pythonPackages;
	}
	if (referencedPackages.size)
		notes.add(
			'Review Python signatures and docstrings before publishing. Static references follow unambiguous chains of named and wildcard imports across detected local packages. Use inherited_members: true for local bases or --generated-docs for external and runtime-generated APIs.'
		);
	const { manifest, errors, warnings } = compiled;
	if (compiled.importedNavigation) {
		config.navigation = compiled.importedNavigation;
		notes.add(
			'Preserved chapter order from ' +
				config.navigation.source +
				'. Reimport to refresh the saved navigation.'
		);
	}
	if (compiled.repositoryImages.size)
		notes.add(
			'Review images referenced by repository documents before publishing: ' +
				[...compiled.repositoryImages.keys()].join(', ') +
				'.'
		);
	onManifest?.(manifest);
	const recoveryHint = !repository && repositoryHint(compiled);
	if (recovery) {
		recovery.hint = recoveryHint;
		recovery.mirror = needsMirror;
	}
	const inventory = migration.report(compiled);
	const warning = importWarning(inventory.download);
	if (warning) warnings.push(warning);
	return {
		config,
		repositoryRecovery: recoveryReport(root, content, detected, compiled),
		frameworks,
		pages: manifest.pages.length,
		migration: { ...inventory, initialIssues },
		mdxFiles,
		apiRepairs,
		generatedRepairs,
		headingRepairs,
		imageRepairs: compiled.imageRepairs.map(({ source, from, to }) => ({ source, from, to })),
		contentIssues: compiled.contentIssues,
		externalLinkSuggestions,
		unresolvedLinks,
		linkRepairGroups: linkRepairGroups(unresolvedLinks),
		...repairs,
		...(websiteVerification && { websiteVerification }),
		issueGroups: groupIssues(compiled.diagnostics, anchors),
		notes: recoveryHint ? [recoveryHint, ...notes] : [...notes],
		errors,
		warnings
	};
}

// Only the managed review build needs this projection. Never serialize the
// import config, generated Markdown, checkout paths or diagnostics into it.
export async function planReview({ root, content, repository }, sitemap) {
	const inspect = (recovery, mdx = false) =>
		planImport(root, content, mdx, false, undefined, [], repository, undefined, {
			recovery,
			sitemap,
			websiteBase: ''
		});
	const recovery = reviewRecovery();
	const plan = await inspect(recovery);
	const { options, hint } = recovery;
	const { images = 0, examples = 0, links = 0 } = plan.repositoryRecovery ?? {};
	const { initialIssues, mappings, conflicts, unmapped } = plan.migration;
	const summary = {
		frameworks: plan.frameworks,
		initialIssues,
		historical: {
			mappings,
			conflicts: conflicts.length,
			unmapped: unmapped.length,
			sitemap: !!sitemap
		},
		options,
		websites: plan.unresolvedLinks
			.filter((link) => link.website)
			.map(({ source, kind, url, website, occurrences }) => ({
				source,
				kind,
				url,
				website,
				occurrences
			})),
		hint,
		images,
		examples,
		links,
		documents: plan.config.repositoryIncludes?.files.length ?? 0,
		python: plan.apiRepairs.filter((item) => item.via === 'python').length,
		matched: !!repository,
		mirror: recovery.mirror
	};
	if (plan.mdxFiles) {
		const trial = reviewRecovery();
		try {
			const preview = await inspect(trial, true);
			const mdx = trial.options.find((item) => item.setting === 'staticMdx');
			if (mdx) {
				const remaining = new Set(trial.missing.map((entry) => JSON.stringify(entry)));
				options.unshift({
					...mdx,
					links: recovery.missing.filter((entry) => !remaining.has(JSON.stringify(entry))),
					errors: preview.errors.length,
					warnings: preview.warnings.length,
					before: plan.errors.length
				});
			}
		} catch {
			// A conflicting MDX route must not prevent sharing the Markdown snapshot.
			summary.mdxConflict = true;
		}
	}
	// Rank by affected references. Review order never participates in saved IDs.
	const impact = (item) => item.occurrences ?? item.links?.length ?? 0;
	options.sort((a, b) => impact(b) - impact(a));
	return summary;
}

function printContentIssues(issues) {
	if (!issues.length) return;
	const labels = {
		'myst-label': 'ambiguous MyST label',
		'myst-role': 'unsupported MyST role',
		'myst-directive': 'unsupported MyST directive',
		'myst-reference': 'unresolved MyST reference',
		'empty-link': 'Markdown link without text or destination',
		'removed-link': 'removed link',
		'page-fallback': 'page fallback',
		'ambiguous-snippet': 'ambiguous snippet',
		'unexpanded-snippet': 'unexpanded snippet directive',
		'incomplete-snippet': 'incomplete code snippet',
		'unavailable-include': 'unavailable include',
		'empty-article': 'empty article',
		'shared-markdown': 'shared Markdown issue',
		'api-reference': 'unavailable API reference',
		'api-limit': 'Python API limit',
		'api-cross-reference': 'unresolved API cross-reference',
		'api-option': 'unsupported API option',
		'api-directive': 'unexpanded API directive',
		'api-fence': 'potentially hidden API directive',
		'template-call': 'unexpanded template call',
		'mdx-import': 'visible MDX import'
	};
	const pages = new Set(issues.map(({ source }) => source));
	console.log('Review content on ' + count(pages.size, 'page') + ' before publishing.');
	for (const [kind, items] of Map.groupBy(issues, (item) => item.kind)) {
		const total = items.reduce((sum, item) => sum + item.occurrences, 0);
		console.log('  ' + count(total, labels[kind]) + ' · See ' + line(items[0].source));
	}
	console.log('Use --json to review contentIssues by source and occurrence count.');
}

function printIssues(plan) {
	const { beforeRepairs, errors, warnings, issueGroups } = plan;
	if (beforeRepairs)
		console.log(
			`Before review there were ${count(beforeRepairs.errors, 'error')} and ${count(beforeRepairs.warnings, 'warning')}.`
		);
	console.log(
		`${plan.websiteVerification ? 'Local validation' : 'Validation'} found ${count(errors.length, 'error')} and ${count(warnings.length, 'warning')} with these settings.`
	);
	if (plan.websiteVerification) {
		const { status, destinations, batches, selections } = plan.websiteVerification;
		const scope = count(destinations, 'website destination');
		if (status === 'verified')
			console.log(
				`Verified ${count(selections, 'selection')} across ${scope} in ${batches} ${batches === 1 ? 'batch' : 'batches'}.`
			);
		else
			console.log(
				`Offline review · ${scope} unverified. Add --verify-website to check online before saving.`
			);
	}
	printContentIssues(plan.contentIssues);
	const actions = new Set();
	for (const { severity, target, count: size, files, examples, action } of issueGroups.slice(
		0,
		8
	)) {
		const where = files > 1 ? ' across ' + count(files, 'file') : '';
		console.log('  ' + count(size, severity) + where + (target ? ' → ' + line(target) : ''));
		console.log('    ' + line(examples[0]));
		if (!actions.has(action)) console.log('    ' + action);
		actions.add(action);
	}
	if (issueGroups.length > 8)
		console.log('Use --json to see all ' + count(issueGroups.length, 'issue group') + '.');
	if (errors.length) {
		const input = plan.migration.singleFile ? 'file' : 'folder';
		console.log(
			`Pass the Markdown ${input} to mark-static preview to browse it with unresolved links. Use --no-config for unfamiliar projects.`
		);
	}
}

function printRepairs(items, numbered) {
	for (const [
		i,
		{ id, setting, kind, from, to, occurrences, source, evidence, matches }
	] of items.entries()) {
		const prefix = numbered ? i + 1 + '. ' : '';
		const mapping = from ? from + ' → ' + to : to;
		const affected = count(
			occurrences,
			setting === 'imageRoot' || kind === 'image' ? 'image' : 'link'
		);
		console.log(line(`  ${prefix}[${id}] ${setting}  ${mapping} (${affected})`));
		console.log(line(`    ${evidence.replace(/\.$/, '')}. See ${source}.`));
		if (setting === 'urlPrefixes') {
			for (const { url, target, fragment } of matches.slice(0, 3))
				console.log(line('    ' + url + ' → ' + target + (fragment ? '#' + fragment : '')));
			if (matches.length > 3)
				console.log('    Use --json to inspect all ' + matches.length + ' matching URLs.');
		}
	}
}

function printReport(plan, source, guide, interactive, reviewFile = false) {
	console.log(
		line(`Found ${count(plan.pages, 'documentation page')} in ${plan.config.content.dir}.`)
	);
	if (plan.frameworks.length) console.log('Detected ' + plan.frameworks.join(', ') + '.');
	printMigration(plan.migration);
	if (plan.config.sharedMarkdown)
		console.log(
			'Recovered ' +
				count(Object.keys(plan.config.sharedMarkdown).length, 'shared article') +
				' in sharedMarkdown.'
		);
	if (plan.repositoryRecovery) {
		const { directory, path, matchedSource, examples, images, links } = plan.repositoryRecovery;
		console.log(
			line(
				'Using ' +
					directory +
					' with documentation at ' +
					path +
					(matchedSource ? ' (matched ' + matchedSource + ')' : '') +
					'.'
			)
		);
		if (examples || images || links)
			console.log(
				'Recovered ' +
					count(examples, 'example file') +
					', ' +
					count(images, 'image') +
					' and ' +
					count(links, 'repository link') +
					'.'
			);
	}
	if (!guide && source.length <= 3000) console.log('\n' + source);
	else
		console.log(
			'Proposed settings include ' +
				Object.keys(plan.config).join(', ') +
				'. Use --json to inspect the config.'
		);
	const python = plan.apiRepairs.filter((item) => item.via === 'python');
	if (python.length) {
		const partial = python.filter((item) => item.missing || item.unsupported).length;
		console.log(
			'Rendered ' +
				count(python.length, 'Python API reference') +
				(partial ? ' (' + partial + ' partial)' : '') +
				'. Use --json to see apiRepairs.'
		);
	}
	if (plan.generatedRepairs.length)
		console.log(
			'Recovered ' +
				count(plan.generatedRepairs.length, 'generated section') +
				' in generatedDocs. Review the snapshot before publishing.'
		);
	if (reviewFile) {
		if (plan.config.staticMdx)
			console.log(
				'Include published MDX files as static Markdown. Review JSX and component imports.'
			);
		for (const { source, evidence } of plan.generatedRepairs)
			console.log(line('  ' + source + ' · ' + evidence));
	}
	if (plan.headingRepairs.length) {
		const links = plan.headingRepairs.reduce((total, item) => total + item.occurrences, 0);
		console.log(
			`Repaired ${count(links, 'link')} with fragmentAliases. Use --json to see the evidence.`
		);
	}
	if (plan.imageRepairs.length)
		console.log(
			'Recovered ' +
				count(plan.imageRepairs.length, 'image reference') +
				' by removing URL prefixes. Use --json to review the paths.'
		);
	for (const note of plan.notes.slice(0, 5)) console.log(line(note));
	if (plan.notes.length > 5) console.log('Use --json to see all import notes.');
	const { repairSuggestions, appliedRepairs } = plan;
	if (appliedRepairs.length) {
		console.log('Applied ' + count(appliedRepairs.length, 'reviewed repair') + '.');
		// Show every selected destination, including page-only choices, before saving.
		printRepairs(reviewFile ? appliedRepairs : appliedRepairs.slice(0, 5));
	}
	printIssues(plan);
	if (
		plan.externalLinkSuggestions.some((item) => !item.verified) ||
		appliedRepairs.some(
			({ setting, to, verified }) =>
				setting === 'linkRepairs' && !verified && /^https:\/\//i.test(to)
		)
	)
		console.log('Check unverified external URLs before publishing.');
	if (plan.unresolvedLinks.length && !interactive && !plan.migration.singleFile) {
		if (guide) {
			printLinkReport(plan);
		} else
			console.log(
				'Use --guide to review shared destinations and repair individual links and images.'
			);
	}
	if (!repairSuggestions.length) {
		if (guide && plan.issueGroups.length && !plan.unresolvedLinks.length)
			console.log('The remaining issues need manual review. Use --json for all diagnostics.');
		return;
	}
	console.log('\nReview ' + count(repairSuggestions.length, 'optional repair'));
	printRepairs(guide ? repairSuggestions : repairSuggestions.slice(0, 5), interactive);
	if (!guide)
		console.log('Use --guide to review all suggestions and choose repairs in a terminal.');
	if (!interactive)
		console.log(
			'Preview a fix with --accept-repair ' +
				repairSuggestions[0].id +
				' --dry-run. Repeat --accept-repair to combine fixes.'
		);
	if (repairSuggestions.some(({ setting }) => setting === 'externalLinks'))
		console.log('Use --accept-external-links to include all suggested HTTPS mappings.');
}

async function guideImport(plan, buildPlan, write, commonJS, manifest) {
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		const choices = plan.repairSuggestions;
		let ids = [];
		if (choices.length) {
			const answer = await rl.question(
				'Choose repair numbers separated by spaces, or press Enter to skip: '
			);
			if (answer.trim()) {
				ids = answer
					.trim()
					.split(/[ ,]+/)
					.map((value) => {
						if (!/^[1-9]\d*$/.test(value) || !choices[value - 1])
							throw new Error('Invalid repair number. No files changed.');
						return choices[value - 1].id;
					});
				plan = await buildPlan(ids);
				printIssues(plan);
			}
		}
		if (plan.unresolvedLinks.length)
			plan = await guideLinks(rl, plan, manifest, (repairs) => buildPlan(ids, repairs));
		if (plan.appliedRepairs.length)
			console.log('To repeat this selection, add ' + replayFlags(plan.appliedRepairs));
		if (write) {
			const source = configSource(plan.config, commonJS);
			if (source.length <= 3000) console.log('\n' + source);
			else console.log('Use --json to review the full config before saving.');
			if (!/^y(es)?$/i.test((await rl.question('Create ' + filename + '? [y/N] ')).trim())) return;
		}
		return plan;
	} finally {
		rl.close();
	}
}

export async function importDocs(args) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			write: { type: 'boolean' },
			'dry-run': { type: 'boolean' },
			json: { type: 'boolean' },
			guide: { type: 'boolean' },
			'accept-repair': { type: 'string', multiple: true, default: [] },
			'review-file': { type: 'string' },
			website: { type: 'string' },
			'verify-website': { type: 'boolean' },
			'repair-link': { type: 'string', multiple: true, default: [] },
			'repair-group': { type: 'string', multiple: true, default: [] },
			'generated-docs': { type: 'string' },
			sitemap: { type: 'string' },
			'accept-redirects': { type: 'boolean' },
			...repositoryFlags,
			'accept-external-links': { type: 'boolean' },
			'verify-api': { type: 'string' },
			'static-mdx': { type: 'boolean' }
		}
	});
	if (positionals.length > 1) throw new Error('Expected one Markdown file or directory.');
	if (values.write && values['dry-run']) throw new Error('Choose --write or --dry-run.');
	const root = process.cwd();
	const reviewApi = apiReview(values['verify-api']);
	const selection =
		values['review-file'] === undefined ? undefined : await readReview(values['review-file']);
	const websiteBase = trustedWebsite(values.website);
	if (values['verify-website'] && !selection?.website)
		throw new Error(
			'Use --verify-website with --website and a review file containing website selections.'
		);
	const reviewIds = selection?.repairs ?? [];
	const recovery = selection?.recovery && reviewRecovery(selection.recovery);
	if (selection?.recovery?.some((id) => id.startsWith('mdx-'))) values['static-mdx'] = true;
	const { content, repository, singleFile } = await resolveRepositoryContent(
		root,
		positionals[0],
		values
	);
	const sitemap = readSitemap(values.sitemap);
	const mirror =
		values['generated-docs'] === undefined
			? undefined
			: await resolveContent(path.resolve(values['generated-docs']));
	const buildPlan = (ids, repairs = {}) =>
		singleFile
			? planSingleFile(root, content, values)
			: planImport(
					root,
					content,
					values['static-mdx'],
					values['accept-external-links'],
					mirror,
					ids,
					repository,
					reviewApi,
					{ ...repairs, sitemap, acceptRedirects: values['accept-redirects'] }
				);
	const ids = values['accept-repair'];
	const commonJS = commonJSConfig(root);
	const interactive =
		values.guide &&
		!values.json &&
		!values['accept-external-links'] &&
		!selection &&
		!values['repair-link'].length &&
		!values['repair-group'].length &&
		!ids.length &&
		process.stdin.isTTY &&
		process.stdout.isTTY;
	let manifest;
	let plan = await buildPlan(ids, {
		reviewIds,
		recovery,
		websiteBase,
		website: selection?.website,
		checkWebsite: values['verify-website'],
		onWebsiteBatch(index, total, size) {
			if (!values.json && total > 1)
				console.error(
					`Checking website batch ${index} of ${total} · ${count(size, 'destination')}`
				);
		},
		linkRepairs: values['repair-link'],
		groupRepairs: values['repair-group'],
		onManifest(value) {
			if (interactive) manifest = value;
		}
	}).catch((error) => {
		if (values.json && error.websiteVerification)
			console.log(JSON.stringify({ websiteVerification: error.websiteVerification }, null, 2));
		throw error;
	});
	if (interactive) {
		printReport(plan, '', true, true);
		plan = await guideImport(plan, buildPlan, values.write, commonJS, manifest);
		if (!plan) return console.log('No files changed.');
	}
	const source = configSource(plan.config, commonJS);
	if (values.write) {
		await fs.writeFile(filename, source, { flag: 'wx' }).catch((error) => {
			if (error.code === 'EEXIST')
				throw new Error(
					'Refusing to overwrite ' +
						filename +
						'. Run import without --write to review the suggested settings.'
				);
			throw error;
		});
		plan.written = filename;
	}
	if (values.json) return console.log(JSON.stringify(plan, null, 2));
	if (!interactive) printReport(plan, source, values.guide, false, !!selection);
	if (values.write)
		console.log('Created ' + filename + '. Run mark-static check to validate the site.');
	else if (lstatSync(filename, { throwIfNoEntry: false }))
		console.log(
			'No files changed. Merge the suggestions you want into the existing ' + filename + '.'
		);
	else if (plan.websiteVerification)
		console.log(
			'No files changed. After reviewing the destinations, use --verify-website --write to check them online and create ' +
				filename +
				'.'
		);
	else console.log('No files changed. Run again with --write to create ' + filename + '.');
}
