import { websiteBase, websiteTarget, websiteScope, websiteBatchSize } from './review-website.js';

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
		const all = item.querySelector('button');
		const choices = Array.from(item.querySelectorAll('input[name="website"]'), (choice) => ({
			choice,
			conflicts: choice.dataset.conflicts
				.split(' ')
				.map((id) => byId.get(id))
				.filter(Boolean)
		}));
		const group = { path, preview, error, all, choices };
		groups.push(group);
		path.addEventListener('input', () => {
			render(group);
			update();
		});
		all?.addEventListener('click', () => {
			const available = choices.filter(({ choice }) => !choice.disabled);
			const select = available.some(({ choice }) => !choice.checked);
			for (const { choice } of available) choice.checked = select;
			update();
		});
	}

	function render(group) {
		const { path, preview, error, choices } = group;
		group.value = path.value;
		const url = websiteTarget(base, path.value, path.dataset?.asset);
		preview.textContent = url || '';
		if (url) preview.href = url;
		else preview.removeAttribute('href');
		error.hidden = !!url;
		path.setAttribute('aria-invalid', String(!url));
		for (const { choice } of choices) choice.checked = false;
	}

	function refresh() {
		base = websiteBase(input.value);
		invalid.hidden = !!base || !input.value;
		input.setAttribute('aria-invalid', String(!invalid.hidden));
		list.hidden = !base;
		for (const group of groups) render(group);
	}

	input.addEventListener('input', () => {
		refresh();
		list.open = !!base;
		update();
	});
	refresh();
	return {
		open() {
			if (!base) input.focus();
			else list.open = true;
			return !!base;
		},
		selection() {
			const links = [];
			const paths = [];
			if (base !== websiteBase(input.value)) refresh();
			for (const group of groups) {
				const { path, choices, error, all } = group;
				if (group.value !== path.value) render(group);
				let available = 0,
					selected = 0;
				for (const { choice, conflicts } of choices) {
					choice.disabled = !base || !error.hidden || conflicts.some((other) => other.checked);
					if (choice.disabled) choice.checked = false;
					else available++;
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
			}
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
		if (jump || (filter.value === 'error' && event.target.closest('a[href^="#proposal-"]'))) {
			filter.value = 'all';
			filterIssues();
			if (jump && !website?.open()) event.preventDefault();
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
