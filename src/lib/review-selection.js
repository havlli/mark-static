import { websiteBase, websiteTarget, websiteScope, websiteBatchSize } from './review-website.js';

function manualChoice(choice, checked) {
	choice.checked = checked;
	delete choice.dataset.bulk;
	if (checked) delete choice.dataset.excluded;
	else choice.dataset.excluded = '';
}

function count(n, label) {
	return n + ' ' + label + (n === 1 ? '' : 's');
}

function pathExcluded(choices) {
	return choices.every(({ choice }) => choice.dataset.excluded !== undefined);
}

// Folders narrow the current report. Approval checks individual sources once,
// so changing a filter or resolving a conflict never grants a new approval.
function bindWebsiteBulk(panel, groups, update) {
	const folder = panel.querySelector('#website-folder');
	if (!folder) return;
	const minimum = panel.querySelector('#website-min');
	const find = panel.querySelector('#website-find');
	const exceptions = panel.querySelector('#website-exceptions');
	const counts = panel.querySelector('#website-counts');
	const samples = panel.querySelector('#website-samples');
	const approve = panel.querySelector('#website-approve');
	const clear = panel.querySelector('#website-clear');
	let pending, approved;

	for (const { exclude, choices } of groups) {
		for (const { choice } of choices)
			choice.addEventListener('change', () => manualChoice(choice, choice.checked));
		exclude?.addEventListener('click', () => {
			const restore = pathExcluded(choices);
			for (const { choice } of choices) {
				if (restore) delete choice.dataset.excluded;
				else manualChoice(choice, false);
			}
			update();
		});
	}

	function reset() {
		folder.value = '';
		minimum.value = '1';
		find.value = '';
		exceptions.checked = false;
	}

	function show() {
		const base = websiteBase(panel.querySelector('#website-base').value);
		const prefix = folder.value;
		const search = find.value.trim();
		const query = (
			base && search.startsWith(base) ? search.slice(base.length) : search
		).toLowerCase();
		const min = Number(minimum.value);
		pending = [];
		approved = [];
		const paths = [];
		let selected = 0,
			covered = 0,
			alternatives = 0,
			excluded = 0,
			edited = 0,
			visible = 0;
		for (const { item, path, choices, uses } of groups) {
			const original = path.defaultValue;
			const inFolder =
				prefix === '/' ? original && !original.includes('/') : original.startsWith(prefix);
			const changed = path.value !== original || !original;
			const match =
				!query ||
				path === panel.ownerDocument.activeElement ||
				original.toLowerCase().includes(query) ||
				path.value.toLowerCase().includes(query);
			const hidden =
				!inFolder ||
				!match ||
				(min > 1 && uses < min) ||
				(exceptions.checked &&
					!changed &&
					!choices.some(({ choice }) => choice.disabled || choice.dataset.excluded !== undefined));
			if (item.hidden !== hidden) item.hidden = hidden;
			if (hidden) continue;
			visible++;
			let eligible = false;
			for (const { choice, conflicts } of choices) {
				if (choice.checked) {
					selected++;
					if (choice.dataset.bulk !== undefined) approved.push(choice);
				} else if (changed) edited++;
				else if (choice.disabled) covered++;
				else if (choice.dataset.excluded !== undefined) excluded++;
				else {
					if (conflicts.length) alternatives++;
					pending.push(choice);
					eligible = true;
				}
			}
			if (eligible) paths.push(original);
		}
		const { destinations, batches } = websiteScope(paths);
		const summary = [
			count(visible, 'group') + ' shown',
			count(selected, 'source') + ' selected',
			covered && covered + ' covered by local or project repairs',
			alternatives && alternatives + ' with local or project alternatives',
			excluded && excluded + ' excluded',
			edited && edited + ' needing individual review'
		].filter(Boolean);
		counts.textContent = summary.join(' · ');
		const active = base && prefix && minimum.validity.valid && !exceptions.checked;
		approve.disabled = !active || !pending.length;
		clear.disabled = !active || !approved.length;
		samples.textContent =
			!active || !pending.length
				? ''
				: [
						`${count(pending.length, 'source')} to approve · ${count(destinations, 'URL')} · ${batches} verification ${batches === 1 ? 'batch' : 'batches'}`,
						...paths.slice(0, 3).map((path) => base + path)
					].join('\n');
	}

	function apply(select) {
		update();
		if ((select ? approve : clear).disabled) return;
		for (const choice of select ? pending : approved) {
			choice.checked = select;
			if (select) choice.dataset.bulk = '';
			else delete choice.dataset.bulk;
		}
		update();
	}
	approve.addEventListener('click', () => apply(true));
	clear.addEventListener('click', () => apply(false));
	find.addEventListener('input', show);
	minimum.addEventListener('input', show);
	return { reset, show };
}

// The snapshot makes no requests. The author independently confirms the
// website and replays the selected IDs against the current source.
function bindWebsite(panel, byId, update) {
	const input = panel.querySelector('#website-base');
	const invalid = panel.querySelector('p[role="alert"]');
	const list = panel.querySelector('details');
	const groups = [];
	let base;

	for (const item of list.querySelectorAll('li')) {
		const path = item.querySelector('input[type="text"]');
		const preview = item.querySelector('a');
		const error = item.querySelector('span');
		const all = item.querySelector('button:not(.exclude)');
		const exclude = item.querySelector('.exclude');
		const choices = Array.from(item.querySelectorAll('input[name="website"]'), (choice) => ({
			choice,
			uses: Number(choice.dataset.uses ?? 1),
			conflicts: choice.dataset.conflicts
				.split(' ')
				.map((id) => byId.get(id))
				.filter(Boolean)
		}));
		const group = { item, path, preview, error, all, exclude, choices };
		groups.push(group);
		path.addEventListener('input', () => {
			render(group);
			update();
		});
		all?.addEventListener('click', () => {
			const available = choices.filter(({ choice }) => !choice.disabled);
			const select = available.some(({ choice }) => !choice.checked);
			for (const { choice } of select ? available : choices) manualChoice(choice, select);
			update();
		});
	}
	const bulk = bindWebsiteBulk(panel, groups, update);

	function render(group, reset = false) {
		const { path, preview, error, choices } = group;
		group.value = path.value;
		const url = websiteTarget(base, path.value, path.dataset?.asset);
		preview.textContent = url || '';
		if (url) preview.href = url;
		else preview.removeAttribute('href');
		error.hidden = !!url;
		path.setAttribute('aria-invalid', String(!url));
		for (const { choice } of choices) {
			choice.checked = false;
			delete choice.dataset.bulk;
			if (reset) delete choice.dataset.excluded;
		}
	}

	function refresh() {
		base = websiteBase(input.value);
		invalid.hidden = !!base || !input.value;
		input.setAttribute('aria-invalid', String(!invalid.hidden));
		list.hidden = !base;
		bulk?.reset();
		for (const group of groups) render(group, true);
	}

	input.addEventListener('input', () => {
		refresh();
		list.open = !!base;
		update();
	});
	refresh();
	return {
		open(jump) {
			if (jump && bulk) {
				bulk.reset();
				bulk.show();
			}
			if (!base) input.focus();
			else list.open = true;
			return !!base;
		},
		selection() {
			const links = [];
			const paths = [];
			if (base !== websiteBase(input.value)) refresh();
			for (const group of groups) {
				const { path, choices, error, all, exclude } = group;
				if (group.value !== path.value) render(group);
				let available = 0,
					selected = 0;
				group.uses = 0;
				for (const { choice, conflicts, uses } of choices) {
					const covered = conflicts.some((other) => other.checked);
					if (!covered) group.uses += uses;
					choice.disabled = !base || !error.hidden || covered;
					if (choice.disabled) {
						choice.checked = false;
						delete choice.dataset.bulk;
					} else available++;
					if (!choice.checked) continue;
					selected++;
					for (const other of conflicts) other.disabled = true;
					const entry = { id: choice.value };
					if (path.value !== path.defaultValue) entry.path = path.value;
					links.push(entry);
				}
				if (selected) paths.push(path.value);
				if (all) {
					all.disabled = !available;
					all.textContent =
						available && available === selected ? 'Clear group' : 'Select available sources';
				}
				if (exclude) {
					exclude.hidden = path.value !== path.defaultValue || available === selected;
					exclude.textContent = pathExcluded(choices) ? 'Allow bulk approval' : 'Exclude path';
				}
			}
			bulk?.show();
			return links.length ? { website: { base, links }, scope: websiteScope(paths) } : undefined;
		}
	};
}

// The report only prepares commands. A selection cannot authorize requests
// or convey a verification result to the importer.
function bindCommands(document, window) {
	const steps = document.querySelector('#review-steps');
	const jump = document.querySelector('#check-selection');
	const online = document.querySelector('#website-command');
	const scope = document.querySelector('#website-scope');
	const localSave = document.querySelector('#local-save');
	const review = document.querySelector('#review-command');
	const verify = document.querySelector('#verify-command');
	jump.addEventListener('click', () => {
		steps.open = true;
	});

	function copy(button, code) {
		const label = button.textContent;
		let timer;
		button.addEventListener('click', async () => {
			const text = code.textContent;
			try {
				await window.navigator.clipboard.writeText(text);
				if (text !== code.textContent) return;
				button.textContent = 'Copied';
			} catch {
				const range = document.createRange();
				range.selectNodeContents(code);
				const selection = window.getSelection();
				selection.removeAllRanges();
				selection.addRange(range);
				button.textContent = 'Selection ready to copy';
			}
			window.clearTimeout(timer);
			timer = window.setTimeout(() => (button.textContent = label), 2200);
		});
	}
	copy(document.querySelector('#copy-review'), review);
	if (online) copy(document.querySelector('#copy-verify'), verify);
	const offline = review.textContent;
	return (count, selected) => {
		jump.hidden = !count;
		review.textContent = offline + (selected ? ' --website ' + selected.website.base : '');
		if (!online) return;
		online.hidden = !selected;
		localSave.hidden = !!selected;
		verify.textContent = selected ? review.textContent + ' --verify-website' : '';
		if (!selected) {
			scope.textContent = '';
			return;
		}
		const { destinations, batches } = selected.scope;
		scope.textContent = `${destinations} unverified website ${destinations === 1 ? 'destination' : 'destinations'} · ${batches} ${batches === 1 ? 'batch' : 'automatic batches'} of up to ${websiteBatchSize}. Repeated paths share one check.`;
	};
}

export function bindReview(document, window) {
	const toolbar = document.querySelector('#selection');
	const download = toolbar.querySelector('button');
	const status = toolbar.querySelector('output');
	const filter = toolbar.querySelector('select');
	const choices = Array.from(document.querySelectorAll('input[name="repair"]'));
	const projects = choices.filter((input) => input.dataset?.covers !== undefined);
	const byId = new Map(choices.map((input) => [input.value, input]));
	const panel = document.querySelector('#website');
	const website = panel && bindWebsite(panel, byId, update);
	const commands = bindCommands(document, window);

	function selectedIds(inputs) {
		return inputs.filter((input) => input.checked).map((input) => input.value);
	}

	function update() {
		for (const input of choices) input.disabled = false;
		for (const project of projects) {
			for (const id of project.dataset.covers.split(' ')) {
				const local = byId.get(id);
				if (!local) continue;
				if (project.checked) {
					local.checked = false;
					local.disabled = true;
				} else if (local.checked) project.disabled = true;
			}
		}
		const selected = website?.selection();
		const count = selectedIds(choices).length + (selected?.website.links.length ?? 0);
		commands(count, selected);
		download.disabled = !count;
		status.textContent = count + ' selected';
		if (selected) {
			const { destinations } = selected.scope;
			status.textContent += ` · ${destinations} ${destinations === 1 ? 'URL' : 'URLs'} to verify`;
		}
		return selected?.website;
	}

	function filterIssues() {
		if (panel) panel.hidden = !['all', 'suggestion', 'website'].includes(filter.value);
		for (const section of document.querySelectorAll('section')) {
			let visible = false;
			for (const item of section.querySelectorAll('li')) {
				item.hidden = filter.value !== 'all' && !item.classList.contains(filter.value);
				if (!item.hidden) visible = true;
			}
			section.hidden = !visible;
		}
	}

	filter.addEventListener('change', () => {
		filterIssues();
		if (filter.value === 'website') website?.open();
	});
	document.addEventListener('click', (event) => {
		const jump = event.target.closest('a[href^="#website-"]');
		if (
			jump ||
			(!['all', 'suggestion'].includes(filter.value) &&
				event.target.closest('a[href^="#proposal-"]'))
		) {
			filter.value = 'all';
			filterIssues();
			if (jump && !website?.open(true)) event.preventDefault();
		}
	});
	document.addEventListener('change', update);
	window.addEventListener('pageshow', () => {
		filterIssues();
		update();
	});
	download.addEventListener('click', () => {
		const selected = update();
		const repairs = selectedIds(choices.filter((input) => input.dataset?.covers === undefined));
		const recovery = selectedIds(projects);
		if (!repairs.length && !recovery.length && !selected) return;
		const selection = selected
			? { version: 3, repairs, recovery, website: selected }
			: projects.length
				? { version: 2, repairs, recovery }
				: { version: 1, repairs };
		const json = JSON.stringify(selection, null, 2);
		const link = document.createElement('a');
		link.download = 'mark-static-repairs.json';
		link.href = window.URL.createObjectURL(new window.Blob([json], { type: 'application/json' }));
		link.click();
		window.setTimeout(() => window.URL.revokeObjectURL(link.href), 1000);
	});
	update();
	document.documentElement.classList.add('interactive');
}

if (typeof document !== 'undefined') bindReview(document, window);
