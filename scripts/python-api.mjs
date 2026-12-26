import { isUtf8 } from 'node:buffer';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parser } from '@lezer/python';
import { publicEntry, resolveDirectory } from './content-paths.mjs';

const identifier = /^[a-zA-Z_]\w*$/;
const maxSymbolParts = 24;

function validSymbol(parts) {
	return (
		parts.length <= maxSymbolParts &&
		parts.every((part) => part.length <= 240 && identifier.test(part)) &&
		parts.join('.').length <= 768
	);
}

// Require a nonempty name between exactly two leading and trailing underscores.
const specialName = /^__(?!_)\w+(?<!_)__$/;

export function isDocumentedSpecial(name, member) {
	return !!member?.doc && !member.members && specialName.test(name);
}

export function resolvePythonPackages(content, packages = {}) {
	if (!packages || typeof packages !== 'object' || Array.isArray(packages))
		throw new Error('pythonPackages must map package names to directories.');
	const roots = new Map();
	for (const [name, dir] of Object.entries(packages)) {
		if (!identifier.test(name) || name === '__proto__' || typeof dir !== 'string')
			throw new Error('Invalid pythonPackages entry: ' + name);
		roots.set(name, resolveDirectory(content, dir, 'pythonPackages'));
	}
	return roots;
}

function literal(text) {
	return /^[ru]?("""|'''|"|')([\s\S]*)\1$/i.exec(text)?.[2];
}

// Lezer puts the elements of an unparenthesized tuple directly on the
// assignment. A single string without a trailing comma is not a tuple.
function readExports(item, read, object) {
	const value = item.getChild('AssignOp')?.nextSibling;
	const comma = item.getChild(',');
	const list = value?.name === 'ArrayExpression' || value?.name === 'TupleExpression';
	if (!value || (list ? value.nextSibling : !comma || comma.from < value.from)) {
		object.dynamicExports = true;
		return;
	}
	// Keep literal names for member selection, but a partial list cannot
	// establish what a wildcard import excludes.
	const names = new Set();
	object.wildcardExports = names;
	object.exports = list ? names : undefined;
	object.dynamicExports = false;
	for (let part = list ? value.firstChild?.nextSibling : value; part; part = part.nextSibling) {
		if ([',', 'Comment', ')', ']'].includes(part.name)) continue;
		const key = part.name === 'String' && literal(read(part));
		if (key && identifier.test(key)) names.add(key);
		else object.dynamicExports = true;
	}
}

function docstring(node, read) {
	while (node?.name === 'Comment') node = node.nextSibling;
	if (
		node?.name !== 'ExpressionStatement' ||
		node.firstChild?.name !== 'String' ||
		node.firstChild.nextSibling ||
		node.firstChild.lastChild?.type.isError
	)
		return '';
	return description(node.firstChild, read);
}

function description(node, read) {
	const value = literal(read(node));
	if (!value) return '';
	const [first, ...lines] = value.replaceAll('\t', '        ').split('\n');
	let margin = Infinity;
	for (const line of lines) if (line.trim()) margin = Math.min(margin, line.search(/\S/));
	return [first.trim(), ...lines.map((line) => line.slice(margin))].join('\n').trim();
}

// No Python imports run, and the resolver never follows an external package.
function imports(node, read, owner, object) {
	const keyword = node.getChild('import');
	if (!keyword) return;
	// A plain import binds a module, never a declaration from a star.
	if (node.firstChild.name !== 'from') {
		let binding;
		for (let part = keyword.nextSibling; part; part = part.nextSibling) {
			if (part.name === 'VariableName' && (!binding || part.prevSibling.name === 'as'))
				binding = read(part);
			if (binding && (part.name === ',' || !part.nextSibling)) {
				(object.shadowed ??= new Set()).add(binding);
				binding = undefined;
			}
		}
		return;
	}
	const source = read(node)
		.slice(4, keyword.from - node.from)
		.trim();
	const [, dots, rest] = /^(\.*)([\w.]*)$/.exec(source) ?? [];
	if ((!dots && !rest) || dots.length > owner.length) {
		if (node.getChild('*')) object.unknownStars = true;
		return;
	}
	const base = dots ? owner.slice(0, owner.length - dots.length + 1) : [];
	if (rest) base.push(...rest.split('.'));
	if (keyword.nextSibling?.name === '*') {
		(object.stars ??= new Map()).set(base.join('.'), base);
		return;
	}
	for (let part = keyword.nextSibling; part; part = part.nextSibling) {
		if (part.name !== 'VariableName') continue;
		const original = read(part);
		if (part.nextSibling?.name === 'as' && part.nextSibling.nextSibling)
			part = part.nextSibling.nextSibling;
		object.members.set(read(part), { alias: [...base, original] });
	}
}

function changesExports(item, read) {
	return (
		['UpdateStatement', 'ExpressionStatement', 'AssignStatement', 'DeleteStatement'].includes(
			item.name
		) && /^(?:del\s+)?__all__\b/.test(read(item))
	);
}

// Only the primary type-checking or optional import block supplies names.
// Other branches can still invalidate a claim that an export is unique.
function guardedImports(item, read, owner, object) {
	const condition = item.firstChild.nextSibling;
	const primary =
		(item.name === 'IfStatement' &&
			condition &&
			['TYPE_CHECKING', 'typing.TYPE_CHECKING'].includes(read(condition))) ||
		(item.name === 'TryStatement' &&
			item.getChild('VariableName') &&
			read(item.getChild('VariableName')) === 'ImportError');
	const body = primary && item.getChild('Body');
	item.cursor().iterate((child) => {
		if (child.name === 'FunctionDefinition' || child.name === 'ClassDefinition') return false;
		if (child.name === 'ImportStatement') {
			const statement = child.node;
			if (body && statement.parent.from === body.from) imports(statement, read, owner, object);
			else if (statement.getChild('*')) object.unknownStars = true;
		} else if (changesExports(child, read)) object.dynamicExports = true;
	});
}

// Only inspect type positions. Never turn arbitrary signature text (such as
// defaults, calls, Literal values or Annotated metadata) into references.
function typeSpans(node, read, offset, spans, depth = 0) {
	if (!node || depth > 24) return;
	const visit = (child) => typeSpans(child, read, offset, spans, depth + 1);
	if (node.name === 'MemberExpression' && node.lastChild.name === 'Subscript') {
		const base = read(node.firstChild);
		visit(node.firstChild);
		if (/(?:^|\.)Literal$/.test(base)) return;
		for (let arg = node.lastChild.firstChild.nextSibling; arg; arg = arg.nextSibling) {
			visit(arg);
			if (/(?:^|\.)Annotated$/.test(base)) break;
		}
	} else if (['VariableName', 'MemberExpression', 'String'].includes(node.name)) {
		const text = read(node);
		const name = node.name === 'String' ? literal(text) : text;
		if (!name || !/^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*$/.test(name)) return;
		const from = node.from - offset + (node.name === 'String' ? text.indexOf(name, 1) : 0);
		spans.push({ from, to: from + name.length, name });
	} else if (
		['TypeDef', 'ParenthesizedExpression', 'BinaryExpression', 'ArrayExpression'].includes(
			node.name
		)
	) {
		for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
	}
}

// Annotated[T, Doc("...")] can contain pages of examples. Move only this
// literal form out of the signature, keeping other annotations intact.
function annotatedDoc(type, read) {
	const param = type.prevSibling;
	const annotation = type.getChild('MemberExpression');
	if (param?.name !== 'VariableName' || !annotation || read(annotation.firstChild) !== 'Annotated')
		return;
	const base = annotation.getChild('Subscript')?.firstChild?.nextSibling;
	const call = base?.nextSibling?.nextSibling;
	if (call?.name !== 'CallExpression' || read(call.firstChild) !== 'Doc') return;
	const end = call.nextSibling;
	if ((end?.name === ',' ? end.nextSibling : end)?.name !== ']') return;
	const value = call.getChild('ArgList')?.firstChild?.nextSibling;
	if (value?.name !== 'String' || value.nextSibling?.name !== ')') return;
	const text = description(value, read);
	if (text) return { annotation, base, param: read(param), text };
}

function functionHeader(def, body, read) {
	const parameters = [];
	const types = [];
	for (let base = def.getChild('ArgList')?.firstChild; base; base = base.nextSibling) {
		if (base.nextSibling?.name === 'AssignOp') break;
		typeSpans(base, read, def.from, types);
	}
	let signature = '';
	let from = def.from;
	for (const type of def.getChild('ParamList')?.getChildren('TypeDef') ?? []) {
		const doc = annotatedDoc(type, read);
		if (!doc) {
			typeSpans(type, read, from - signature.length, types);
			continue;
		}
		parameters.push([doc.param, doc.text]);
		signature += read({ from, to: doc.annotation.from });
		typeSpans(doc.base, read, doc.base.from - signature.length, types);
		signature += read(doc.base);
		from = doc.annotation.to;
	}
	typeSpans(def.getChild('TypeDef'), read, from - signature.length, types);
	signature += read({ from, to: body.from });
	return { signature: signature.trim(), parameters, types };
}

// A syntax error in a body should not invalidate the surrounding declaration.
function invalidDeclaration(node) {
	let broken = false;
	node.cursor().iterate((child) => {
		if (child.name === 'Body') return false;
		if (child.type.isError) broken = true;
	});
	return broken;
}

function attribute(name, item, read, instance = false) {
	const type = item.getChild('TypeDef');
	const doc = docstring(item.nextSibling, read);
	// A string literal can declare a module or class constant. Constructor
	// values are implementation details, even when they happen to be strings.
	const string =
		!instance && item.lastChild.name === 'String' && literal(read(item.lastChild)) !== undefined;
	if (!doc && !type && !string) return;
	const types = [];
	if (type) typeSpans(type, read, type.from - name.length, types);
	return { doc, types, signature: name + (type ? read(type) : string ? ': str' : '') };
}

function instanceAttributes(init, members, read) {
	for (const decorator of init.parent.getChildren('Decorator')) {
		const name = decorator.getChildren('VariableName').at(-1);
		if (name && ['staticmethod', 'classmethod'].includes(read(name))) return;
	}
	let receiver = init.getChild('ParamList')?.firstChild?.nextSibling;
	while (receiver?.name === 'Comment') receiver = receiver.nextSibling;
	if (receiver?.name !== 'VariableName') return;

	// Only direct, single-target assignments to the first parameter. Do not
	// descend into control flow, nested definitions or attributes of a field.
	for (const item of init.getChild('Body').getChildren('AssignStatement')) {
		const target = item.firstChild;
		if (
			target.name !== 'MemberExpression' ||
			target.firstChild.name !== 'VariableName' ||
			read(target.firstChild) !== read(receiver) ||
			target.lastChild.name !== 'PropertyName' ||
			target.nextSibling?.name === ',' ||
			item.getChildren('AssignOp').length > 1 ||
			invalidDeclaration(item)
		)
			continue;
		const name = read(target.lastChild);
		if (!identifier.test(name)) continue;
		const field = attribute(name, item, read, true);
		if (!field) continue;
		const existing = members.get(name);
		if (!existing) members.set(name, field);
		else if (!existing.parameters) {
			// Fill gaps in an attribute, preserving class declarations and methods.
			existing.doc ||= field.doc;
			if (existing.signature === name) {
				existing.signature = field.signature;
				existing.types = field.types;
			}
		}
	}
}

// A class may document a hook purely for type checkers. Only read direct
// declarations under an exact guard with no competing elif or else branch.
function* statements(node, read, module) {
	for (let item = node; item; item = item.nextSibling) {
		if (!module && item.name === 'IfStatement') {
			const condition = item.firstChild.nextSibling;
			const body = condition?.nextSibling;
			if (
				body?.name === 'Body' &&
				body.firstChild?.name === ':' &&
				!body.nextSibling &&
				['TYPE_CHECKING', 'typing.TYPE_CHECKING'].includes(read(condition))
			) {
				for (let child = body.firstChild.nextSibling; child; child = child.nextSibling)
					yield { item: child, typeOnly: true };
			}
		} else yield { item, typeOnly: false };
	}
}

function declarations(node, read, depth, owner) {
	const module = !!owner;
	const object = { members: new Map(), doc: docstring(node, read) };
	// Bound class descent by the same dotted-name limit as direct lookups.
	if (depth >= maxSymbolParts) return object;
	let init, fallbacks, hidden;
	for (const { item, typeOnly } of statements(node, read, module)) {
		const members = typeOnly ? (fallbacks ??= new Map()) : object.members;
		if (
			module &&
			(item.name === 'StatementGroup' || (item.name.endsWith('Statement') && item.getChild('Body')))
		)
			guardedImports(item, read, owner, object);
		if (module && item.name === 'ImportStatement') {
			imports(item, read, owner, object);
			continue;
		}
		if (item.name === 'AssignStatement' && item.firstChild.name === 'VariableName') {
			const name = read(item.firstChild);
			if (typeOnly && !specialName.test(name)) continue;
			if (name === '__all__' && module) {
				readExports(item, read, object);
			} else {
				const field = attribute(name, item, read);
				if (field) members.set(name, field);
				else if (module) (object.shadowed ??= new Set()).add(name);
				// Even an undocumented assignment like __hash__ = None
				// takes precedence over a type-only declaration.
				else if (!typeOnly && specialName.test(name)) (hidden ??= new Set()).add(name);
			}
			continue;
		}
		if (module && changesExports(item, read)) object.dynamicExports = true;
		const def = item.name === 'DecoratedStatement' ? item.lastChild : item;
		if (def?.name !== 'FunctionDefinition' && def?.name !== 'ClassDefinition') continue;
		if (typeOnly && def.name === 'ClassDefinition') continue;
		const id = def.getChild('VariableName');
		const body = def.getChild('Body');
		if (!body || !id || body.firstChild?.name !== ':') continue;
		const name = read(id);
		if (typeOnly && !specialName.test(name)) continue;
		if (invalidDeclaration(def)) continue;
		const header = functionHeader(def, body, read);
		if (header.signature.length > 16384) continue;
		if (!typeOnly && !module && name === '__init__' && def.name === 'FunctionDefinition')
			init = def;
		const start = body.firstChild.nextSibling;
		const child =
			def.name === 'ClassDefinition'
				? declarations(start, read, depth + 1)
				: { doc: docstring(start, read) };
		// Prefer a property's getter over its setter.
		if (
			members.has(name) &&
			item.name === 'DecoratedStatement' &&
			read(item.firstChild).includes('.setter')
		)
			continue;
		members.set(name, { ...child, ...header });
	}
	if (init) instanceAttributes(init, object.members, read);
	for (const [name, member] of fallbacks ?? []) {
		if (!object.members.has(name) && !hidden?.has(name) && isDocumentedSpecial(name, member))
			object.members.set(name, member);
	}
	return object;
}

function parseModule(text, parts, isPackage) {
	const read = (node) => text.slice(node.from, node.to);
	const tree = parser.parse(text);
	const owner = isPackage ? parts : parts.slice(0, -1);
	const result = declarations(tree.topNode.firstChild, read, parts.length, owner);
	result.module = parts;
	// Bare tuples constrain both ends of a wildcard import. Preserve the
	// existing declaration listing for modules without wildcard imports.
	if (result.stars) result.exports = result.wildcardExports;
	// Bind after reading the entire module, including forward declarations.
	// References never cause another module to be opened or imported.
	function qualify(name, relative = false) {
		const [head, ...tail] = name.split('.');
		if (head === parts[0] && tail.length) return name;
		const binding = result.members.get(head);
		if (binding?.alias) return [...binding.alias, ...tail].join('.');
		if (binding) return [...parts, name].join('.');
		// In docstring type fields, "models.Client" may refer to a sibling
		// module even without a runtime import. Never search by basename.
		if (relative && tail.length && owner.length) return [...owner, name].join('.');
	}
	function bind(value, qualified, scope = qualify) {
		value.qualified = qualified;
		// Class bases use the enclosing scope. The class docstring and its
		// members can also refer to a nested class by its local name.
		value.qualifySignature = scope;
		value.qualify = scope;
		if (!value.members) return;
		if (!value.module) {
			value.qualify = (name, relative) => {
				const head = name.split('.', 1)[0];
				if (value.members.get(head)?.members) return qualified + '.' + name;
				return scope(name, relative);
			};
		}
		for (const [name, child] of value.members)
			if (!child.alias) bind(child, qualified + '.' + name, value.qualify);
	}
	bind(result, parts.join('.'));
	return result;
}

// Cache parsed declarations across pages in one compilation. Record both hits
// and misses on each reader so incremental edits invalidate the right pages.
export function pythonResolver(context, files) {
	const { contentRoot, pythonPackages, pythonModules } = context;
	function entries(dir) {
		if (!context.pythonDirectories.has(dir)) {
			const listing = readdirSync(dir, { withFileTypes: true });
			context.pythonDirectories.set(dir, new Map(listing.map((entry) => [entry.name, entry])));
		}
		return context.pythonDirectories.get(dir);
	}
	// A module name must also match on a case-insensitive filesystem.
	function exact(root, file) {
		let dir = root;
		for (const part of file.split('/')) {
			const names = entries(dir);
			if ((dir !== root && names.has('.git')) || !names.has(part)) return false;
			dir = path.join(dir, part);
		}
		return true;
	}
	// Only enumerate an initializer's own directory. Each selected name still
	// goes through normal resolution, including ambiguity and input limits.
	function submodules({ directory }) {
		const names = new Set();
		files.set(directory, { absolute: directory, submodules: true });
		for (const entry of entries(directory).values()) {
			const file = entry.name;
			if (file.startsWith('_') || file === 'node_modules') continue;
			if (entry.isFile() && file.endsWith('.py') && identifier.test(file.slice(0, -3)))
				names.add(file.slice(0, -3));
			if (entry.isDirectory() && identifier.test(file)) {
				const child = path.join(directory, file);
				if (!publicEntry(directory, file + '/__init__.py')?.isFile()) continue;
				const listing = entries(child);
				if (!listing.has('.git') && listing.get('__init__.py')?.isFile()) names.add(file);
			}
			if (names.size > 2048) return;
		}
		return new Set([...names].sort());
	}
	const seen = new Set();
	let bytes = 0;
	function load(parts) {
		const [name, ...rest] = parts;
		const root = pythonPackages.get(name) ?? contentRoot;
		const local = !pythonPackages.has(name);
		const stem = (local ? parts : rest).join('/');
		const found = [];
		for (const file of stem ? [stem + '.py', stem + '/__init__.py'] : ['__init__.py']) {
			const absolute = path.join(root, file);
			if (!seen.has(absolute)) {
				if (seen.size >= 2048) return;
				seen.add(absolute);
				files.set(absolute, { absolute, relative: file, apiPackage: local ? undefined : name });
			}
			const entry = publicEntry(root, file);
			if (entry?.isFile() && exact(root, file)) found.push({ file, absolute, size: entry.size });
		}
		// Only an absent module permits trying a shorter prefix. An ambiguous
		// or unreadable module must not resolve to a same-named class.
		if (!found.length) return null;
		if (found.length > 1) return;
		const { file, absolute, size } = found[0];
		const input = files.get(absolute);
		if (!input.included) bytes += size;
		if (size > 1024 * 1024 || bytes > 8 * 1024 * 1024) return;
		const key = absolute + '\0' + parts.join('.');
		if (!pythonModules.has(key)) {
			const data = readFileSync(absolute);
			if (!isUtf8(data) || data.includes(0)) return;
			const isPackage = path.basename(file) === '__init__.py';
			const value = parseModule(data.toString(), parts, isPackage);
			if (isPackage) value.directory = path.dirname(absolute);
			pythonModules.set(key, value);
		}
		input.included = true;
		return pythonModules.get(key);
	}

	// Load exact modules only. Resolving a missing source as another wildcard
	// or alias would turn a single lookup into a recursive package search.
	function wildcardSources(parent) {
		const sources = [];
		for (const parts of parent.stars.values()) {
			if (parts.length < 2 || parts[0] !== parent.module[0] || !validSymbol(parts)) return;
			const source = load(parts);
			if (!source || source === parent || source.dynamicExports) return;
			// Only a single source with an explicit parent export can rely on
			// Python's default public names. Otherwise every list must be known.
			if (!source.wildcardExports && (parent.stars.size > 1 || !parent.exports)) return;
			sources.push(source);
		}
		return sources;
	}

	// Cache per reader so every page tracks even the non-matching sources.
	const wildcards = new Map();
	function wildcardMember(parent, name) {
		if (parent.unknownStars || parent.shadowed?.has(name)) return;
		if (parent.exports ? !parent.exports.has(name) : name.startsWith('_')) return;
		if (!wildcards.has(parent)) wildcards.set(parent, wildcardSources(parent));
		let found;
		for (const source of wildcards.get(parent) ?? []) {
			if (source.wildcardExports ? !source.wildcardExports.has(name) : name.startsWith('_'))
				continue;
			const member = source.members.get(name);
			if (found || !member || member.alias) return;
			found = member;
		}
		return found;
	}

	function resolve(parts, depth = 0) {
		if (depth > 12 || !validSymbol(parts)) return;
		// Prefer the longest module prefix, then follow the remaining names
		// through declared classes and their members.
		for (let i = parts.length; i >= 1; i--) {
			let value = load(parts.slice(0, i));
			if (value === null) continue;
			if (!value) return;
			for (let j = i; j < parts.length; j++) {
				const name = parts[j];
				let member = value.members?.get(name);
				if (!member && value.stars) member = wildcardMember(value, name);
				value = member;
				if (!value) return;
				if (value.alias) {
					if (value.alias[0] !== parts[0]) return;
					return resolve([...value.alias, ...parts.slice(j + 1)], depth + 1);
				}
			}
			return value;
		}
	}
	return { resolve, submodules };
}
