// Served only with a static review report. The download contains IDs only.
// No project data is inserted into this script or sent back to a server.
const toolbar = document.querySelector('#selection');
const download = toolbar.querySelector('button');
const status = toolbar.querySelector('output');
const filter = toolbar.querySelector('select');
const choices = Array.from(document.querySelectorAll('input[name="repair"]'));
const projects = choices.filter((input) => input.dataset?.covers !== undefined);
const byId = new Map(choices.map((input) => [input.value, input]));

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
	const count = selectedIds(choices).length;
	download.disabled = !count;
	status.textContent = count + ' selected';
}

function filterIssues() {
	for (const section of document.querySelectorAll('section')) {
		let visible = false;
		for (const item of section.querySelectorAll('li')) {
			item.hidden = filter.value !== 'all' && !item.classList.contains(filter.value);
			if (!item.hidden) visible = true;
		}
		section.hidden = !visible;
	}
}

filter.addEventListener('change', filterIssues);
document.addEventListener('click', (event) => {
	if (filter.value === 'error' && event.target.closest('a[href^="#proposal-"]')) {
		filter.value = 'all';
		filterIssues();
	}
});
document.addEventListener('change', update);
window.addEventListener('pageshow', update);
download.addEventListener('click', () => {
	const repairs = selectedIds(choices.filter((input) => input.dataset?.covers === undefined));
	const recovery = selectedIds(projects);
	if (!repairs.length && !recovery.length) return;
	const selection = projects.length ? { version: 2, repairs, recovery } : { version: 1, repairs };
	const json = JSON.stringify(selection, null, 2);
	const link = document.createElement('a');
	link.download = 'mark-static-repairs.json';
	link.href = window.URL.createObjectURL(new window.Blob([json], { type: 'application/json' }));
	link.click();
	window.setTimeout(() => window.URL.revokeObjectURL(link.href), 1000);
});
update();
document.documentElement.classList.add('interactive');
