// Served only with a static review report. The download contains IDs only.
// No project data is inserted into this script or sent back to a server.
const toolbar = document.querySelector('#selection');
const download = toolbar.querySelector('button');
const status = toolbar.querySelector('output');
const filter = toolbar.querySelector('select');
const choices = document.querySelectorAll('input[name="repair"]');

function selectedIds() {
	return Array.from(choices)
		.filter((input) => input.checked)
		.map((input) => input.value);
}

function update() {
	const count = selectedIds().length;
	download.disabled = !count;
	status.textContent = count + ' selected';
}

filter.addEventListener('change', () => {
	for (const section of document.querySelectorAll('section')) {
		let visible = false;
		for (const item of section.querySelectorAll('li')) {
			item.hidden = filter.value !== 'all' && !item.classList.contains(filter.value);
			if (!item.hidden) visible = true;
		}
		section.hidden = !visible;
	}
});

document.addEventListener('change', update);
window.addEventListener('pageshow', update);
download.addEventListener('click', () => {
	const repairs = selectedIds();
	if (!repairs.length) return;
	const json = JSON.stringify({ version: 1, repairs }, null, 2);
	const link = document.createElement('a');
	link.download = 'mark-static-repairs.json';
	link.href = window.URL.createObjectURL(new window.Blob([json], { type: 'application/json' }));
	link.click();
	window.setTimeout(() => window.URL.revokeObjectURL(link.href), 1000);
});
update();
document.documentElement.classList.add('interactive');
