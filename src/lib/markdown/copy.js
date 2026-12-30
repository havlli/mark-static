function codeText(block) {
	// Highlighted lines may be split across many spans. Ignore their layout
	// and remove only the final newline supplied by the Markdown renderer.
	const text = block.querySelector('br') ? block.innerText : block.textContent;
	return text.replace(/\n$/, '');
}

function selectCode(block) {
	const range = block.ownerDocument.createRange();
	range.selectNodeContents(block);
	let last = block;
	while (last.lastChild) last = last.lastChild;
	if (last.nodeType === 3 && last.data.endsWith('\n')) range.setEnd(last, last.length - 1);
	const selection = block.ownerDocument.getSelection();
	selection.removeAllRanges();
	selection.addRange(range);
}

export function enhanceCopy(article, status, messages) {
	const view = article.ownerDocument.defaultView;
	const buttons = article.querySelectorAll('button.ms-copy-code');
	const links = article.querySelectorAll('a.ms-heading-anchor');
	let current;
	let timer;
	let request = 0;

	function clear() {
		view.clearTimeout(timer);
		current?.removeAttribute('data-copied');
		current = undefined;
		status.textContent = '';
	}

	async function copy(event) {
		const control = event.target.closest('button.ms-copy-code, a.ms-heading-anchor');
		if (!control) return;
		// Keep native fragment navigation, including open-in-new-tab gestures.
		const link = control.tagName === 'A';
		if (
			link &&
			(event.defaultPrevented ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey ||
				event.button !== 0)
		)
			return;
		const block = control.previousElementSibling;
		const id = ++request;
		clear();
		try {
			await view.navigator.clipboard.writeText(link ? control.href : codeText(block));
			if (id !== request) return;
			current = control;
			control.setAttribute('data-copied', '');
			status.textContent = link ? messages.linkCopied : messages.codeCopied;
		} catch {
			// Insecure origins and denied permissions still support manual copy.
			if (id !== request) return;
			if (!link) selectCode(block);
			status.textContent = link ? messages.linkFallback : messages.codeSelected;
		}
		timer = view.setTimeout(clear, 2500);
	}

	article.addEventListener('click', copy);
	for (const button of buttons) button.hidden = false;
	for (const link of links) link.title = messages.copyLink;
	return () => {
		request++;
		article.removeEventListener('click', copy);
		for (const button of buttons) button.hidden = true;
		for (const link of links) link.removeAttribute('title');
		clear();
	};
}
