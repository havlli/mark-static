import { messagesFor } from './messages.js';
import { createSearchEntry } from './search.js';

// Index once per manifest. Only the returned view depends on the current request.
export function createReader({ editions, pages, searchIndex }, docsLabel, loadSections) {
	const byPrefix = new Map();
	const byVersion = new Map();
	for (const edition of editions) {
		const { version, prefix } = edition;
		if (!byVersion.has(version)) byVersion.set(version, []);
		byVersion.get(version).push(edition);
		const entries = [];
		const pageByRoute = new Map();
		let pending;
		byPrefix.set(prefix, {
			edition,
			navigation: edition.navigation,
			firstPageRoute: edition.firstPageRoute,
			messages: messagesFor(edition, edition.locale === editions[0].locale ? docsLabel : undefined),
			searchIndex: entries,
			pageByRoute,
			loadSearch() {
				if (!edition.searchFile) return Promise.resolve(entries);
				pending ??= loadSections(edition.searchFile)
					.then((sections) =>
						sections.map(([route, parts]) => createSearchEntry(pageByRoute.get(route), parts))
					)
					.catch((error) => {
						pending = undefined;
						throw error;
					});
				return pending;
			},
			routes: new Map()
		});
	}
	for (const page of pages) {
		const group = byPrefix.get(page.edition);
		group.routes.set(page.translationKey, page.route);
		group.pageByRoute.set(page.route, page);
	}
	for (const entry of searchIndex) byPrefix.get(entry.edition).searchIndex.push(entry);

	return (page) => {
		const { edition, navigation, firstPageRoute, messages, searchIndex, loadSearch } = byPrefix.get(
			page?.edition ?? ''
		);
		function option(target, label) {
			const matching = byPrefix.get(target.prefix).routes.get(page?.translationKey);
			return {
				label,
				locale: target.locale,
				active: edition === target,
				matched: !!matching,
				route: matching ?? target.firstPageRoute
			};
		}
		const languages = byVersion.get(edition.version).map((item) => option(item, item.localeLabel));
		const versions = Array.from(byVersion.values(), (group) => {
			const target = group.find((item) => item.locale === edition.locale) ?? group[0];
			return option(target, target.versionLabel);
		});
		return {
			edition,
			navigation,
			firstPageRoute,
			messages,
			searchIndex,
			loadSearch,
			languages,
			versions
		};
	};
}
