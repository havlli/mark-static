// The server renders every example with a visible label. Only hide panels
// after their controls exist, so the article is readable without JavaScript.
export function enhanceTabs(article, label, watchHash = true) {
	const groups = [];
	function select(group, index, sync = true) {
		group.panels.forEach((panel, i) => {
			panel.hidden = i !== index;
			group.buttons[i].setAttribute('aria-selected', String(i === index));
			group.buttons[i].tabIndex = i === index ? 0 : -1;
		});
		if (!sync || !group.name) return;
		const value = group.panels[index].dataset.msPanel;
		for (const other of groups) {
			if (other === group || other.name !== group.name) continue;
			const match = other.panels.findIndex((panel) => panel.dataset.msPanel === value);
			if (match !== -1) select(other, match, false);
		}
	}

	for (const container of article.querySelectorAll('[data-ms-tabs]')) {
		const panels = [...container.querySelectorAll(':scope > [data-ms-panel]')];
		if (!panels.length || panels.some((p) => !p.id || !p.firstElementChild?.matches('strong')))
			continue;
		const list = document.createElement('div');
		list.setAttribute('role', 'tablist');
		list.setAttribute('aria-label', label);
		const group = { name: container.dataset.msTabs, panels, list, buttons: [] };
		groups.push(group);
		container.prepend(list);
		panels.forEach((panel, index) => {
			const button = document.createElement('button');
			button.type = 'button';
			button.textContent = panel.firstElementChild.textContent;
			button.id = panel.id + '-tab';
			while (document.getElementById(button.id)) button.id += '-tab';
			button.setAttribute('role', 'tab');
			button.setAttribute('aria-controls', panel.id);
			panel.setAttribute('role', 'tabpanel');
			panel.setAttribute('aria-labelledby', button.id);
			panel.tabIndex = 0;
			group.buttons.push(button);
			list.append(button);

			button.onclick = () => select(group, index);
			button.onkeydown = (event) => {
				if (event.altKey || event.ctrlKey || event.metaKey) return;
				const step = window.getComputedStyle(list).direction === 'rtl' ? -1 : 1;
				let next;
				switch (event.key) {
					case 'ArrowRight':
						next = index + step;
						break;
					case 'ArrowLeft':
						next = index - step;
						break;
					case 'Home':
						next = 0;
						break;
					case 'End':
						next = panels.length - 1;
						break;
					default:
						return;
				}
				event.preventDefault();
				next = (next + panels.length) % panels.length;
				select(group, next);
				group.buttons[next].focus();
			};
		});
		select(
			group,
			Math.max(
				0,
				panels.findIndex((p) => p.dataset.msDefault === 'true')
			),
			false
		);
	}

	function revealTarget(target) {
		if (!target || !article.contains(target)) return;
		let changed = false;
		for (const group of groups) {
			const index = group.panels.findIndex((panel) => panel.contains(target));
			if (index !== -1 && group.panels[index].hidden) {
				select(group, index);
				changed = true;
			}
		}
		return changed;
	}

	function reveal() {
		if (!window.location.hash) return;
		let id;
		try {
			id = decodeURIComponent(window.location.hash.slice(1));
		} catch {
			return;
		}
		const target = document.getElementById(id) || document.getElementsByName(id)[0];
		if (revealTarget(target)) target.scrollIntoView({ block: 'nearest' });
	}

	// A repeated click on the current fragment does not fire hashchange.
	function follow(event) {
		if (event.target.closest('a')?.href === window.location.href) reveal();
	}
	if (watchHash && groups.length) {
		window.addEventListener('hashchange', reveal);
		document.addEventListener('click', follow, true);
		reveal();
	}
	return {
		reveal,
		revealTarget,
		destroy() {
			window.removeEventListener('hashchange', reveal);
			document.removeEventListener('click', follow, true);
			for (const { list, panels } of groups) {
				list.remove();
				for (const panel of panels) {
					panel.hidden = false;
					panel.removeAttribute('tabindex');
					panel.removeAttribute('role');
					panel.removeAttribute('aria-labelledby');
				}
			}
		}
	};
}
