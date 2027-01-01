// Both downloads receive only the worker's sanitized review. Keep them
// separate from site state, which includes source and publishing details.
export function count(total, label) {
	return total + ' ' + label + (total === 1 ? '' : 's');
}

export function reviewSummary(review) {
	return [
		count(review.pages.length, 'page'),
		count(review.images.length, 'local image'),
		count(review.excluded, 'page') + ' excluded',
		count(review.skipped, 'file') + ' skipped'
	].join(' · ');
}

// A local repair has exact matches. A checkout can only be estimated here.
// Avoid counting the same occurrences in both alternatives.
export function checkoutAdvice(review) {
	const proposed = new Map();
	for (const rule of review.suggested) {
		for (const { source, before, count } of rule.matches) {
			const key = source + '\n' + before.split('#')[0];
			proposed.set(key, (proposed.get(key) ?? 0) + count);
		}
	}
	let total = 0;
	for (const { kind, items } of review.problems) {
		if (!['Outside the folder', 'Page missing', 'Image missing'].includes(kind)) continue;
		for (const { source, target, count } of items) {
			if (
				kind !== 'Outside the folder' &&
				!/^(?:\.\.\/|\/[^/]|examples?\/|demo\/|changelog\.md)/i.test(target)
			)
				continue;
			const key = source + '\n' + target.split('#')[0].replace(/\/$/, '');
			const local = kind === 'Page missing' ? Math.min(count, proposed.get(key) ?? 0) : 0;
			if (local) proposed.set(key, proposed.get(key) - local);
			total += count - local;
		}
	}
	if (!total) return;
	const best = review.suggested[0];
	const first = best?.count
		? total > best.count
		: total * 2 >= review.problems.reduce((sum, group) => sum + group.count, 0);
	const path = review.repositoryPath;
	const known =
		typeof path === 'string' && path.length <= 512 && /^\w[\w.-]*(?:\/[\w][\w.-]*)*$/.test(path);
	const hint = known
		? ''
		: ' If several folders match, choose the original one with --repository-path docs/guide.';
	const command =
		'npx mark-static import . --repository ../upstream' +
		(known ? ' --repository-path ' + path : '') +
		' --guide --dry-run';
	const reason = count(total, 'reference') + ' may depend on neighboring files.';
	const local = best?.count
		? 'The repair from ' +
			best.from +
			' to ' +
			best.to +
			' matches ' +
			count(best.count, 'link') +
			'.'
		: '';
	return {
		first,
		command,
		priority:
			(first
				? 'Check the matching checkout first. '
				: local
					? 'Review the local repair first. '
					: '') + (first ? [reason, local] : [local, reason]).filter(Boolean).join(' '),
		detail:
			'From the extracted project ZIP, replace ../upstream with a trusted checkout of the same version.' +
			hint +
			' Compare the dry run with your current review. Check added files and external links before publishing.'
	};
}

export function reviewText(review) {
	const lines = [
		'mark-static migration review',
		'',
		reviewSummary(review),
		'Review filenames and local paths before sharing. External addresses and query strings are omitted.',
		'Checks apply to this offline reader. Test your published URLs and old section bookmarks separately.'
	];
	function section(title) {
		lines.push('', title, '-'.repeat(title.length));
	}
	const advice = checkoutAdvice(review);
	if (advice) {
		section('Check neighboring folders');
		lines.push(advice.priority, advice.detail, advice.command);
	}
	function findings(title, groups) {
		section(title + ' · ' + groups.reduce((sum, group) => sum + group.count, 0));
		for (const { kind, count, advice, items } of groups) {
			lines.push('', kind + ' × ' + count, advice);
			for (const item of items)
				lines.push(
					'  ' + item.source + (item.target ? ' → ' + item.target : '') + ' × ' + item.count
				);
		}
	}
	findings('Unavailable references', review.problems);
	findings('Unsupported content', review.unsupported);
	for (const [title, rules] of [
		['Approved reader repairs', review.applied],
		['Suggested repairs awaiting approval', review.suggested]
	]) {
		if (!rules.length) continue;
		section(title);
		for (const rule of rules) {
			lines.push(
				`${rule.stale ? 'Approval paused · ' : ''}${rule.from} → ${rule.to} · ${count(rule.count, 'link')} · ${count(rule.pages, 'destination page')}`
			);
			for (const { source, before, after, count } of rule.matches)
				lines.push(`  ${source} · ${before} → ${after} × ${count}`);
		}
	}
	section('Old page bookmarks');
	if (!review.bookmarks.length) lines.push('No numbered bookmarks imported.');
	for (const { old, path, current } of review.bookmarks)
		lines.push(`${old} · ${path} → ${current === null ? 'Missing page' : current || 'Matched'}`);
	section('Reader pages');
	lines.push('Page · Reader bookmark · Section IDs · Code blocks · External links (unchecked)');
	for (const { source, bookmark, headings, codeBlocks, externalLinks } of review.pages)
		lines.push([source, bookmark || 'Withheld', headings, codeBlocks, externalLinks].join(' · '));
	section('Local images');
	if (!review.images.length) lines.push('No local images included.');
	for (const { path, sources } of review.images)
		lines.push(path + ' · Used by ' + sources.join(', '));
	return lines.join('\n') + '\n';
}
