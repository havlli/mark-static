export function searchBody(sections) {
	return sections
		.flatMap(({ title, text, code }) => [title, text, code])
		.filter(Boolean)
		.join(' ');
}

export function createSearchEntry(page, sections) {
	const breadcrumb = page.breadcrumb.map((item) => item.title);
	return {
		id: page.id,
		edition: page.edition,
		title: page.title,
		section: breadcrumb[0] || page.title,
		category: breadcrumb.at(-2) ?? '',
		subcategory: page.title,
		breadcrumb,
		description: page.description,
		tags: page.tags,
		route: page.route,
		headings: page.headings,
		sections,
		searchText: [
			...breadcrumb,
			page.description,
			...page.tags,
			page.searchText ?? searchBody(sections)
		]
			.filter(Boolean)
			.join(' ')
	};
}
