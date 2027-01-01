// Included verbatim in the local preview and in index.html. No network or storage.
/* global enhanceTabs */
const navigation = document.querySelector('nav');
const links = [...navigation.querySelectorAll('a')];
const content = document.querySelector('#content');
const articles = [...content.querySelectorAll('article')];
const tabs = new WeakMap();
// In a shared single-file reader the host supplies only the heading.
// Resolve it against this document's own generated page ID.
const focused = articles.length === 1 && window.location.hash.startsWith('#read=');
if (focused) document.body.classList.add('reader');
const search = document.querySelector('input');
const index = articles.map((article, i) =>
	(links[i].textContent + ' ' + article.textContent).toLowerCase()
);

function filter() {
	const terms = search.value.toLowerCase().trim().split(/\s+/);
	let matches = 0;
	for (const [i, link] of links.entries()) {
		link.hidden = !terms.every((term) => index[i].includes(term));
		if (!link.hidden) matches++;
	}
	navigation.querySelector('p').hidden = matches > 0;
	navigation.querySelector('[role=status]').textContent = matches + ' matching pages';
	navigation.scrollTo(0, 0);
}

function showPage(focus) {
	let hash = window.location.hash.slice(1);
	if (focused && hash.startsWith('read=')) {
		const heading = hash.slice(5);
		hash = articles[0].id + (heading ? '-' + heading : '');
	}
	const prior = hash.match(/^page-[0-9]+(?=-|$)/)?.[0];
	if (prior) {
		const match = articles.find((article) => article.dataset?.legacy === prior);
		if (match) hash = match.id + hash.slice(prior.length);
	}
	const i = articles.findIndex(({ id }) => hash === id || hash.startsWith(id + '-'));
	const notice = document.querySelector('#missing-bookmark');
	if (notice) notice.hidden = !hash || i >= 0;
	const current = Math.max(i, 0);
	const page = articles[current];
	if (search.value) {
		search.value = '';
		filter();
	}
	for (const [n, article] of articles.entries()) {
		article.hidden = n !== current;
		links[n].removeAttribute('aria-current');
	}
	const link = links[current];
	link.setAttribute('aria-current', 'page');
	document.title = page.getAttribute('aria-label');
	for (const image of page.querySelectorAll('img[data-image]')) {
		const source = document.getElementById(image.dataset.image);
		if (source) image.src = source.content.textContent;
		else image.replaceWith('Image unavailable');
		image.removeAttribute('data-image');
	}
	let target;
	try {
		target = document.getElementById(decodeURIComponent(hash));
	} catch {
		// A malformed fragment still opens its page.
	}
	if (!page.contains(target)) {
		if (focused && notice && hash && hash !== page.id) {
			notice.textContent = 'This heading was not found. Showing the start of the file.';
			notice.hidden = false;
		}
		target = page;
	}
	if (!tabs.has(page) && typeof enhanceTabs === 'function')
		tabs.set(page, enhanceTabs(page, 'Examples', false));
	tabs.get(page)?.revealTarget(target);
	for (
		let parent = target.parentElement;
		parent && parent !== page;
		parent = parent.parentElement
	) {
		if (parent.tagName === 'DETAILS') parent.open = true;
	}
	content.scrollTop = target === page ? 0 : target.offsetTop - 16;
	navigation.scrollTo(link.offsetLeft - 12, link.offsetTop - 12);
	if (focus) target.focus({ preventScroll: true });
}

search.addEventListener('input', filter);
search.addEventListener('keydown', (event) => {
	if (event.isComposing) return;
	if (event.key === 'Enter') links.find((link) => !link.hidden)?.click();
	if (event.key === 'Escape') {
		search.value = '';
		filter();
	}
});
document.querySelector('.skip').addEventListener('click', (event) => {
	event.preventDefault();
	content.focus();
});
const dialog = document.querySelector('dialog');
dialog.querySelector('button').onclick = () => dialog.close();
dialog.querySelector('.outside').onclick = () => {
	const url = dialog.querySelector('p').textContent;
	if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
	dialog.close();
};
document.addEventListener('click', (event) => {
	const outside = event.target.closest('button[data-url]');
	if (outside) {
		dialog.querySelector('p').textContent = outside.dataset.url;
		dialog.showModal();
	}
	const link = event.target.closest('a[href^="#page-"]');
	if (link && link.hash === window.location.hash) {
		event.preventDefault();
		showPage(true);
	}
});
window.addEventListener('hashchange', () => showPage(true));
showPage(false);
