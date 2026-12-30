// The article scrolls inside <main>. Cache offsets in that coordinate system so
// a scroll never has to read the layout of every heading on a long API page.
export function currentHeading(entries, top, height, max, target, inset = 0) {
	if (!entries.length) return;
	// Adjacent headings can fall above the reading line together. Respect a
	// direct fragment only at its landing position, including clamped scrolls.
	if (target && Math.abs(top - Math.min(max, Math.max(0, target.top - inset))) <= 1) {
		return target;
	}
	if (top <= 1 || max <= 1) return entries[0];
	if (top >= max - 1) return entries.at(-1);

	const line = top + Math.min(120, Math.max(72, height * 0.18));
	let low = 0;
	let high = entries.length;
	while (low + 1 < high) {
		const mid = (low + high) >>> 1;
		if (entries[mid].top <= line) low = mid;
		else high = mid;
	}
	return entries[low];
}

export function followArticle(list, headings, select) {
	const main = list.closest('main');
	const body = main.querySelector('.docs-body');
	const viewport = list.parentElement;
	let entries;
	let target;
	let inset;
	let active = null;
	let frame;

	function measure() {
		const origin = main.getBoundingClientRect().top - main.scrollTop;
		entries = [];
		target = undefined;
		inset = Number.parseFloat(window.getComputedStyle(main).scrollPaddingTop) || 0;
		const fragment = body.querySelector(':target');
		for (const [index, { id }] of headings.entries()) {
			const heading = document.getElementById(id);
			if (!heading || !body.contains(heading) || !heading.getClientRects().length) continue;
			const entry = { index, top: heading.getBoundingClientRect().top - origin };
			entries.push(entry);
			if (heading === fragment) target = entry;
		}
	}

	function update() {
		frame = undefined;
		if (!entries) measure();
		const top = Math.max(0, main.scrollTop);
		const height = main.clientHeight;
		const max = main.scrollHeight - height;
		const next = currentHeading(entries, top, height, max, target, inset);
		if (next === active) return;
		active = next;
		select(next?.index);
		const link = next && list.children[next.index];
		if (!link || !link.offsetHeight) {
			list.style.removeProperty('--marker-height');
			return;
		}
		const y = link.offsetTop;
		const size = link.offsetHeight;
		const start = viewport.scrollTop;
		const end = start + viewport.clientHeight;
		list.style.setProperty('--marker-y', y + 'px');
		list.style.setProperty('--marker-height', size + 'px');
		// Move only the outline. scrollIntoView would also move the article.
		if (y < start || y + size > end) {
			viewport.scrollTo({ top: y - (viewport.clientHeight - size) / 2 });
		}
	}

	function schedule() {
		frame ??= window.requestAnimationFrame(update);
	}
	function invalidate() {
		entries = undefined;
		schedule();
	}

	const sizes = new window.ResizeObserver(invalidate);
	for (const node of [main, body, viewport, list]) sizes.observe(node);
	// A tab switch, disclosure or live edit can move headings without resizing the page.
	const changes = new MutationObserver(invalidate);
	changes.observe(body, { subtree: true, childList: true, attributeFilter: ['hidden', 'open'] });
	main.addEventListener('scroll', schedule, { passive: true });
	window.addEventListener('hashchange', invalidate);
	schedule();

	return () => {
		sizes.disconnect();
		changes.disconnect();
		main.removeEventListener('scroll', schedule);
		window.removeEventListener('hashchange', invalidate);
		window.cancelAnimationFrame(frame);
	};
}
