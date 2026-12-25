// The checkout only includes a script-based API redirect. Link to the
// generated reference, preferring local docs/api/*.md when available.
const classes = [
	'Aggregate',
	'AggregationCursor',
	'Array',
	'ArraySubdocument',
	'Buffer',
	'Connection',
	'Document',
	'DocumentArray',
	'Error',
	'Map',
	'Model',
	'Mongoose',
	'Query',
	'QueryCursor',
	'Schema',
	'SchemaArray',
	'SchemaArrayOptions',
	'SchemaBoolean',
	'SchemaBuffer',
	'SchemaBufferOptions',
	'SchemaDateOptions',
	'SchemaDocumentArray',
	'SchemaNumber',
	'SchemaNumberOptions',
	'SchemaObjectId',
	'SchemaObjectIdOptions',
	'SchemaString',
	'SchemaStringOptions',
	'SchemaSubdocument',
	'SchemaType',
	'SchemaTypeOptions',
	'SchemaUUID',
	'Subdocument',
	'UUID',
	'VirtualType'
];

const properties = new Map([
	['Schema-Types', 'Schema.Types'],
	['Schema-reserved', 'Schema.reserved'],
	['Error-ValidatorError', 'Error.ValidatorError'],
	['SchemaDateOptions-expires', 'SchemaDateOptions.prototype.expires'],
	['Mongoose-Decimal128', 'Mongoose.prototype.Decimal128']
]);

function symbol(type, member) {
	if (!member) return type + '()';
	const property = properties.get(type + '-' + member);
	if (property) return property;
	const isStatic =
		(type === 'Model' && member !== 'save') ||
		(type === 'SchemaType' && ['cast', 'checkRequired'].includes(member));
	return type + (isStatic ? '.' : '.prototype.') + member + '()';
}

function referencePage(source, mapUnfenced) {
	const entries = new Map();
	return mapUnfenced(source, (text) =>
		text
			.replace(/^#### (Example|Note):$/gim, '**$1:**')
			.replace(/^## `([\w.$~()[\]]+)`$/gm, (_, name) => {
				// Preserve the exact case and punctuation used by the API's own
				// table of contents. Repeated definitions keep distinct headings.
				const count = (entries.get(name) ?? 0) + 1;
				entries.set(name, count);
				const label = count > 1 ? ' (definition ' + count + ')' : '';
				return '<h2 id="' + name + '"><code>' + name + '</code>' + label + '</h2>';
			})
			.replace(/\]\(https:\/\/mongoosejs\.com\/docs\/api\/([a-z]+)\.md(?=[#)])/g, '](/api/$1.html')
	);
}

export default {
	transformMarkdown(source, { file, mapUnfenced }) {
		if (file === 'api.md' && source.includes('redirect-old-api.js'))
			return (
				'# Mongoose API\n\n' +
				classes.map((name) => '- [' + name + '](api/' + name.toLowerCase() + '.html)').join('\n')
			);
		if (file.startsWith('api/')) return referencePage(source, mapUnfenced);
		return mapUnfenced(source, (text) =>
			text
				.replaceAll('](https://mongoosejs.com/docs/api/', '](/api/')
				.replace(
					/\]\((\/?(?:\.\.?\/)*)api(?:\/[a-z]+)?\.html#([a-z]+)_([A-Za-z]+)(?:-([\w$]+))?\)/g,
					(_, prefix, page, type, member) =>
						'](' + prefix + 'api/' + page + '.html#' + symbol(type, member) + ')'
				)
				.replaceAll('api/document.html#Document)', 'api/document.html)')
		);
	}
};
