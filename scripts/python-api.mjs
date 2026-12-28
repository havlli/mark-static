import { isUtf8 } from 'node:buffer';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parser } from '@lezer/python';
import { publicEntry, resolveDirectory } from './content-paths.mjs';
import { exportPlan } from './python-exports.mjs';

const identifier = /^[a-zA-Z_]\w*$/;
const maxSymbolParts = 24;
const maxReexports = 12;
const maxHierarchy = 64;
const MiB = 1024 * 1024;
const maxModuleBytes = 2 * MiB;
const maxArticleBytes = 8 * MiB;

export function validPythonSymbol(parts) {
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
	// A mixed sequence needs expansion before any of its names are trusted.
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
function imports(node, read, owner, object, { conditional = false, guard, topLevel = false } = {}) {
	const keyword = node.getChild('import');
	if (!keyword || invalidDeclaration(node)) {
		object.unknownStars = true;
		return;
	}
	// A plain import binds a module, never a declaration from a star.
	if (node.firstChild.name !== 'from') {
		let parts = [];
		let alias;
		for (let part = keyword.nextSibling; part; part = part.nextSibling) {
			if (part.name === 'VariableName') {
				if (part.prevSibling.name === 'as') alias = read(part);
				else parts.push(read(part));
			}
			if (parts.length && (part.name === ',' || !part.nextSibling)) {
				const binding = alias ?? parts[0];
				if (binding === '__all__') object.dynamicExports = true;
				if (binding === '__getattr__') object.completeBindings = false;
				(object.shadowed ??= new Set()).add(binding);
				if (!conditional) (object.imports ??= new Map()).set(binding, alias ? parts : [binding]);
				parts = [];
				alias = undefined;
			}
		}
		return;
	}
	const source = read(node)
		.slice(4, keyword.from - node.from)
		.replace(/[ \t]+/g, '');
	const [, dots, rest] = /^(\.*)([\w.]*)$/.exec(source) ?? [];
	if ((!dots && !rest) || dots.length > owner.path.length) {
		object.unknownStars = true;
		return;
	}
	const base = dots ? owner.path.slice(0, owner.path.length - dots.length + 1) : [];
	if (rest) base.push(...rest.split('.'));
	if (keyword.nextSibling?.name === '*') {
		if (conditional) (object.conditionalStars ??= new Map()).set(base.join('.'), base);
		else (object.stars ??= new Map()).set(base.join('.'), base);
		return;
	}
	for (let part = keyword.nextSibling; part; part = part.nextSibling) {
		if (part.name !== 'VariableName') continue;
		const original = read(part);
		if (part.nextSibling?.name === 'as' && part.nextSibling.nextSibling)
			part = part.nextSibling.nextSibling;
		const binding = read(part);
		if (binding === '__all__') object.dynamicExports = true;
		if (binding === '__getattr__') object.completeBindings = false;
		if (conditional) {
			// A backport can supply the only local implementation. Never
			// choose between two local modules or follow the external path.
			if (owner.isLocal(base) && guard?.external?.(binding)) {
				object.members.set(binding, { alias: [...base, original], guarded: true });
			} else (object.shadowed ??= new Set()).add(binding);
		} else {
			const alias = [...base, original];
			const existing = object.members.get(binding);
			const same = existing?.alias?.join('.') === alias.join('.');
			if (existing && (guard || existing.guarded) && !same)
				(object.shadowed ??= new Set()).add(binding);
			// Guarded names can be documented, but cannot prove the value
			// of a computed export list like an unconditional import can.
			const direct = topLevel && (!existing || (existing.direct && same));
			guard?.names.add(binding);
			if (!existing) guard?.primary?.set(binding, base);
			object.members.set(binding, { alias, direct, guarded: !!guard || !!existing?.guarded });
		}
	}
}

function changesExports(item, read) {
	return (
		['UpdateStatement', 'ExpressionStatement', 'AssignStatement', 'DeleteStatement'].includes(
			item.name
		) && /^(?:del\s+)?__all__\b/.test(read(item))
	);
}

// Only recognize one explicit import-error handler. Lezer puts the exception
// type and the temporary "as" binding directly on the try statement.
function importHandler(node, read) {
	if (node.name !== 'TryStatement' || node.getChildren('except').length !== 1) return;
	const type = node.getChild('except').nextSibling;
	const matches = (part) =>
		part?.name === 'VariableName' && ['ImportError', 'ModuleNotFoundError'].includes(read(part));
	if (type?.name === 'TupleExpression') {
		if (!type.getChild('VariableName')) return;
		for (let part = type.firstChild.nextSibling; part?.nextSibling; part = part.nextSibling) {
			if (![',', 'Comment'].includes(part.name) && !matches(part)) return;
		}
	} else if (!matches(type)) return;
	let handler = type.nextSibling;
	let exception;
	if (handler?.name === 'as') {
		exception = handler.nextSibling;
		if (exception?.name !== 'VariableName') return;
		handler = exception.nextSibling;
	}
	if (handler?.name === 'Body') return { body: node.getChild('Body'), handler, exception };
}

function simpleImportGuard(guard) {
	if (!guard?.body || guard.handler.nextSibling) return false;
	let found = false;
	for (let part = guard.body.firstChild; part; part = part.nextSibling) {
		if (part.name === ':' || part.name === 'Comment') continue;
		if (part.name !== 'ImportStatement' || part.getChild('*') || invalidDeclaration(part))
			return false;
		found = true;
	}
	return found;
}

function unwrapped(node) {
	while (node?.name === 'ParenthesizedExpression') node = node.firstChild?.nextSibling;
	return node;
}

function typeChecking(node, read, object) {
	const test = unwrapped(node);
	if (!test) return false;
	if (read(test) === 'typing.TYPE_CHECKING') {
		return (
			!object.members.has('typing') &&
			(!object.shadowed?.has('typing') || object.imports?.get('typing')?.join('.') === 'typing')
		);
	}
	if (read(test) !== 'TYPE_CHECKING' || object.shadowed?.has('TYPE_CHECKING')) return false;
	const flag = object.members.get('TYPE_CHECKING');
	return (
		!flag ||
		(flag.direct &&
			['typing.TYPE_CHECKING', 'typing_extensions.TYPE_CHECKING'].includes(flag.alias.join('.')))
	);
}

// TYPE_CHECKING is false at runtime, even in a version-gated type stub.
// Retain the existing explicit import paths for type-only re-exports.
function runtimeBranch(item, read, object) {
	const test = unwrapped(item.firstChild.nextSibling);
	const body = item.getChild('Body');
	if (!test || !body || item.getChild('elif') || invalidDeclaration(item)) return;
	if (
		test.name === 'UnaryExpression' &&
		test.firstChild.name === 'not' &&
		typeChecking(test.lastChild, read, object)
	)
		return body;
	if (body.nextSibling?.name !== 'else' || body.getChild('ImportStatement')) return;
	if (typeChecking(test, read, object)) return body.nextSibling.nextSibling;
	if (
		test.name === 'BinaryExpression' &&
		test.firstChild.nextSibling?.name === 'and' &&
		typeChecking(test.lastChild, read, object) &&
		/^sys\.version_info\s*(?:[<>]=?|==|!=)\s*\(\s*\d+\s*,\s*\d+\s*\)$/.test(
			read(unwrapped(test.firstChild))
		)
	)
		return body.nextSibling.nextSibling;
}

// Some packages build a lazy namespace from the imports in this block.
// Inspect the eager path without calling the installer or evaluating flags.
function lazyImportGuard(condition, read, object) {
	const test = unwrapped(condition);
	if (
		test?.name !== 'BinaryExpression' ||
		test.firstChild.nextSibling?.name !== 'or' ||
		!typeChecking(test.firstChild, read, object)
	)
		return false;
	const negative = unwrapped(test.lastChild);
	if (negative?.name !== 'UnaryExpression' || negative.firstChild.name !== 'not') return false;
	const call = unwrapped(negative.lastChild);
	if (call?.name !== 'CallExpression' || call.lastChild.firstChild?.nextSibling?.name !== ')')
		return false;
	const name = read(call.firstChild);
	if (!validPythonSymbol(name.split('.')) || object.shadowed?.has(name)) return false;
	const imported = object.members.get(name);
	const helper = imported?.direct ? imported.alias.at(-1) : name.split('.').at(-1);
	return /^_*(?:install_)?lazy_import(?:er|s)?$/.test(helper);
}

// Only consider a concrete backport when the entire handler is one statement.
// Other branches can still invalidate a claim that an export is unique.
function guardedImports(item, read, owner, object) {
	const condition = item.firstChild.nextSibling;
	const branch = item.name === 'IfStatement' && item.getChild('Body');
	const lazy = branch && !branch.nextSibling && lazyImportGuard(condition, read, object);
	const attempt = importHandler(item, read);
	const body = branch && (lazy || typeChecking(condition, read, object)) ? branch : attempt?.body;
	let guard;
	if (lazy) {
		guard = { names: new Set() };
		// Static names do not describe everything the loader could install.
		object.completeBindings = false;
	} else if (simpleImportGuard(attempt)) {
		const statements = attempt.handler.getChildren('Statement');
		const primary = new Map();
		guard = {
			...attempt,
			names: new Set(),
			primary,
			external(name) {
				const source = primary.get(name);
				if (!source) return false;
				primary.delete(name);
				if (!owner.isLocal(source)) return true;
				// Even when neither branch is read, removing this root would
				// make the fallback appear to be the only local implementation.
				if (source[0] !== owner.path[0]) (object.guardPackages ??= new Set()).add(source[0]);
				return false;
			},
			fallback: statements.length === 1 ? statements[0] : undefined
		};
	}
	item.cursor().iterate((child) => {
		if (child.name === 'FunctionDefinition' || child.name === 'ClassDefinition') return false;
		if (child.name === 'ImportStatement') {
			const statement = child.node;
			const primary = body && statement.parent.from === body.from;
			imports(statement, read, owner, object, {
				conditional: !primary || (lazy && !!statement.getChild('*')),
				guard: primary || guard?.fallback?.from === statement.from ? guard : undefined
			});
		} else if (changesExports(child, read)) object.dynamicExports = true;
	});
	return guard;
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

// Only positional base expressions determine inheritance. A type argument
// or metaclass may refer to another class without inheriting its members.
function classBases(def, read) {
	const bases = [];
	for (let arg = def.getChild('ArgList')?.firstChild.nextSibling; arg; arg = arg.nextSibling) {
		if (arg.nextSibling?.name === 'AssignOp' || arg.name === '**') break;
		if (['Comment', ',', ')'].includes(arg.name)) continue;
		let base = arg;
		while (base.name === 'ParenthesizedExpression' || base.lastChild?.name === 'Subscript')
			base =
				base.name === 'ParenthesizedExpression' ? base.firstChild.nextSibling : base.firstChild;
		if (!['VariableName', 'MemberExpression'].includes(base.name)) return null;
		const parts = read(base).split('.');
		if (!validPythonSymbol(parts) || bases.length >= maxHierarchy) return null;
		bases.push(parts);
	}
	return bases;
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

function instanceAttributes(init, object, read) {
	const { members } = object;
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
		if (!field) {
			(object.shadowed ??= new Set()).add(name);
			continue;
		}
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

// Reuse the same selected branches when analyzing a computed __all__.
function* moduleStatements(node, read, object, branches) {
	for (let item = node; item; item = item.nextSibling) {
		const body =
			item.name === 'IfStatement' &&
			(object ? runtimeBranch(item, read, object) : branches.get(item.from));
		if (body?.name === 'Body' && body.firstChild?.name === ':') {
			if (object) branches.set(item.from, body);
			for (let child = body.firstChild.nextSibling; child; child = child.nextSibling) yield child;
		} else yield item;
	}
}

// A class may document a hook purely for type checkers. Only read direct
// declarations under an exact guard with no competing elif or else branch.
function* statements(node, read, object, branches) {
	if (branches) {
		for (const item of moduleStatements(node, read, object, branches))
			yield { item, typeOnly: false };
		return;
	}
	for (let item = node; item; item = item.nextSibling) {
		if (item.name === 'IfStatement') {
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

// An assignment's value need not be constant to know which names it binds.
// Reserve every target we don't document, including names nested in unpacking.
// Never infer a declaration from a value or treat a property as a module name.
function reserveTarget(target, read, object, depth = 0) {
	if (depth >= maxSymbolParts) return false;
	switch (target.name) {
		case 'VariableName': {
			const name = read(target);
			object.imports?.delete(name);
			(object.shadowed ??= new Set()).add(name);
			if (name === '__all__') object.dynamicExports = true;
			return name !== '__getattr__';
		}
		case 'TupleExpression':
		case 'ParenthesizedExpression':
		case 'ArrayExpression':
			for (let part = target.firstChild.nextSibling; part?.nextSibling; part = part.nextSibling) {
				if (part.name === ',' || part.name === '*' || part.name === 'Comment') continue;
				if (!reserveTarget(part, read, object, depth + 1)) return false;
			}
			return true;
		case 'MemberExpression':
			return target.firstChild.name === 'VariableName' && target.lastChild.name === 'PropertyName';
		default:
			return false;
	}
}

function singleAssignment(item) {
	const target = item.firstChild;
	if (item.name !== 'AssignStatement' || target.name !== 'VariableName') return false;
	const next = target.nextSibling;
	const op = next?.name === 'TypeDef' ? next.nextSibling : next;
	return !op || (op.name === 'AssignOp' && item.getChildren('AssignOp').length === 1);
}

// A dependency guard can install a sentinel for an unavailable declaration.
// Recognize only simple chains and a placeholder taking the caught exception.
function placeholder(item, read, guard) {
	if (!guard?.handler || item.name !== 'AssignStatement' || item.parent.from !== guard.handler.from)
		return false;
	let value = item.firstChild;
	while (value?.name === 'VariableName') {
		let op = value.nextSibling;
		if (op?.name === 'TypeDef') op = op.nextSibling;
		if (op?.name !== 'AssignOp') return false;
		value = op.nextSibling;
	}
	if (!value || value.nextSibling) return false;
	if (value.name === 'None' || value.name === 'Ellipsis') return true;
	if (value.name !== 'CallExpression' || !guard.exception) return false;
	const factory = value.firstChild;
	const arg = value.getChild('ArgList')?.firstChild?.nextSibling;
	return (
		factory.name === 'VariableName' &&
		/(?:^|_)placeholder(?:_|$)/i.test(read(factory)) &&
		arg?.name === 'VariableName' &&
		read(arg) === read(guard.exception) &&
		arg.nextSibling?.name === ')'
	);
}

function knownTargets(item, read, object, guard, direct) {
	// Direct single assignments are recorded by declarations, even when
	// undocumented. Deletions and possible assignments only veto a name.
	if (direct && singleAssignment(item)) return read(item.firstChild) !== '__getattr__';
	const end = item.getChildren('AssignOp').at(-1) ?? item.getChild('UpdateOp');
	const fallback = placeholder(item, read, guard);
	for (
		let part = item.firstChild;
		part && (!end || part.from < end.from);
		part = part.nextSibling
	) {
		if (['del', ',', '*', 'TypeDef', 'AssignOp', 'Comment'].includes(part.name)) continue;
		if (fallback) {
			const name = read(part);
			if (guard.names.has(name) || object.members.get(name)?.parameters) {
				guard.names.add(name);
				continue;
			}
		}
		if (!reserveTarget(part, read, object)) return false;
	}
	return true;
}

function knownStatement(node, read, object, guarded, item) {
	switch (node.name) {
		case 'TryStatement': {
			const guard = importHandler(node, read);
			// The visitor checks assignments and imports in every arm, including
			// else and finally. Python also binds and then deletes the exception.
			return !!guard && (!guard.exception || reserveTarget(guard.exception, read, object));
		}
		case 'AssignStatement':
		case 'DeleteStatement':
		case 'UpdateStatement':
			return knownTargets(
				node,
				read,
				object,
				guarded,
				node.name === item.name && node.from === item.from
			);
		case 'FunctionDefinition':
		case 'ClassDefinition': {
			const id = node.getChild('VariableName');
			if (!id || !node.getChild('Body') || ['__getattr__', '__all__'].includes(read(id)))
				return false;
			if (guarded?.fallback?.from === node.from && guarded.external(read(id))) {
				guarded.definition = node;
				return true;
			}
			const statement = node.parent.name === 'DecoratedStatement' ? node.parent : node;
			return statement.from === item.from || reserveTarget(id, read, object);
		}
		case 'DecoratedStatement':
		case 'ExpressionStatement':
		case 'IfStatement':
		case 'ImportStatement':
		case 'PassStatement':
		case 'StatementGroup':
			return true;
		default:
			return false;
	}
}

// Only use absence as evidence when every statement's possible bindings are known.
function knownBindings(item, read, object, guarded) {
	let known = true;
	let classEnd = 0;
	item.cursor().iterate((child) => {
		const { name } = child;
		if (name === 'Body') {
			if (child.node.parent.name === 'FunctionDefinition') return false;
			if (child.node.parent.name === 'ClassDefinition') classEnd = Math.max(classEnd, child.to);
		}
		if (
			child.type.isError ||
			name === 'NamedExpression' ||
			name === 'ScopeStatement' ||
			(name === 'AssignOp' && read(child) === ':=')
		)
			known = false;
		// Class assignments have their own scope. Still check for explicit
		// global writes, parse errors and bindings in decorators and defaults.
		if (name === 'PropertyName' && ['__dict__', 'exec', 'eval'].includes(read(child)))
			known = false;
		if (name === 'VariableName') {
			const key = read(child);
			if (
				['exec', 'eval', 'globals', 'setattr', 'delattr'].includes(key) ||
				(key === 'locals' && child.from >= classEnd)
			)
				known = false;
			if (key === 'vars') {
				// Iterating a namespace view does not introduce module bindings.
				const call = child.node.parent;
				const access = call.parent;
				if (
					call.name !== 'CallExpression' ||
					access.name !== 'MemberExpression' ||
					!['keys', 'values', 'items'].includes(read(access.lastChild))
				)
					known = false;
			}
		}
		if (
			child.from >= classEnd &&
			child.type.is('Statement') &&
			!knownStatement(child.node, read, object, guarded, item)
		)
			known = false;
	});
	return known;
}

// PEP 562 lets a module load an attribute on first access. Only follow
// literal equality tests whose entire arm imports and returns one binding.
function lazyAttributes(def, read, owner, object) {
	const params = def.getChild('ParamList');
	const key = params?.firstChild?.nextSibling;
	if (
		def.firstChild.name !== 'def' ||
		key?.name !== 'VariableName' ||
		params.getChildren('VariableName').length !== 1 ||
		params.getChild('AssignOp') ||
		object.stars ||
		object.unknownStars ||
		object.shadowed?.has('__getattr__')
	)
		return;
	const statements = def.getChild('Body').getChildren('Statement');
	if (statements[0]?.name === 'ExpressionStatement' && docstring(statements[0], read))
		statements.shift();
	if (statements.at(-1)?.name === 'RaiseStatement') statements.pop();
	const aliases = new Map();
	for (const item of statements) {
		if (item.name !== 'IfStatement' || item.getChild('else') || invalidDeclaration(item)) return;
		for (const body of item.getChildren('Body')) {
			const test = body.prevSibling;
			if (
				test?.name !== 'BinaryExpression' ||
				read(test.firstChild) !== read(key) ||
				read(test.firstChild.nextSibling) !== '==' ||
				test.lastChild.name !== 'String'
			)
				return;
			const name = literal(read(test.lastChild));
			if (!name || !identifier.test(name) || aliases.has(name) || aliases.size >= 2048) return;
			const [source, result, extra] = body.getChildren('Statement');
			if (
				source?.name !== 'ImportStatement' ||
				result?.name !== 'ReturnStatement' ||
				extra ||
				result.firstChild.nextSibling?.name !== 'VariableName' ||
				result.firstChild.nextSibling.nextSibling ||
				invalidDeclaration(result)
			)
				return;
			const local = { members: new Map() };
			imports(source, read, owner, local);
			const alias = local.members.get(read(result.lastChild))?.alias;
			if (!alias || local.members.size !== 1) return;
			aliases.set(name, alias);
		}
	}
	for (const [name, alias] of aliases) {
		if (!owner.isLocal(alias) || object.shadowed?.has(name)) continue;
		const existing = object.members.get(name);
		// A matching type-only import also supplies a runtime name here.
		if (!existing || (!existing.direct && existing.alias?.join('.') === alias.join('.')))
			object.members.set(name, { alias, guarded: true });
	}
}

// A runtime branch may publish an earlier implementation as run = _run
// alongside type-only overloads. Rename just the declaration in the header.
function runtimeFunction(item, read, name, object) {
	const op = item.firstChild.nextSibling;
	if (
		op?.name !== 'AssignOp' ||
		op.nextSibling?.name !== 'VariableName' ||
		op.nextSibling.nextSibling
	)
		return;
	const source = read(op.nextSibling);
	if (source !== '_' + name || object.members.has(name) || object.shadowed?.has(source)) return;
	const member = object.members.get(source);
	if (!member?.parameters || member.members) return;
	const signature = member.signature.replace(/^((?:async\s+)?def\s+)_/, '$1');
	if (signature === member.signature) return;
	const types = member.types.map((span) => ({ ...span, from: span.from - 1, to: span.to - 1 }));
	return { ...member, signature, types };
}

// A class can be decorated after its definition as C = decorate(C).
// Require a local function with one final return of its unchanged first
// parameter. Attribute writes are fine, but never infer the added members.
function returnsInput(def, body, read) {
	if (def.firstChild.name !== 'def') return false;
	const first = def.getChild('ParamList')?.firstChild?.nextSibling;
	const result = body.getChildren('Statement').at(-1);
	if (
		first?.name !== 'VariableName' ||
		result?.name !== 'ReturnStatement' ||
		result.firstChild.nextSibling?.name !== 'VariableName' ||
		result.firstChild.nextSibling.nextSibling ||
		read(first) !== read(result.lastChild)
	)
		return false;
	const writes = {};
	let safe = true;
	body.cursor().iterate((child) => {
		if (!safe || child.from === result.from) return false;
		const { name } = child;
		if (child.type.isError || name === 'yield' || name === 'NamedExpression') safe = false;
		if (!child.type.is('Statement')) return;
		if (name === 'AssignStatement') safe = knownTargets(child.node, read, writes);
		else if (name !== 'IfStatement' && name !== 'ExpressionStatement') safe = false;
	});
	return safe && !writes.shadowed?.has(read(first));
}

function preservesClass(item, read, object, name) {
	if (!object.members.get(name)?.members || object.stars || object.conditionalStars) return false;
	let call = item.firstChild.nextSibling?.nextSibling;
	if (call?.name !== 'CallExpression' || call.nextSibling || invalidDeclaration(item)) return false;
	for (let depth = 0; depth < maxReexports; depth++) {
		if (call.firstChild.name !== 'VariableName') return false;
		const helper = read(call.firstChild);
		if (!object.members.get(helper)?.returnsInput || object.shadowed?.has(helper)) return false;
		const arg = call.getChild('ArgList')?.firstChild?.nextSibling;
		if (![',', ')'].includes(arg?.nextSibling?.name)) return false;
		if (arg.name === 'VariableName') return read(arg) === name;
		if (arg.name !== 'CallExpression') return false;
		call = arg;
	}
	return false;
}

function declarations(node, read, depth, owner, branches) {
	const module = !!owner;
	const object = { members: new Map(), doc: docstring(node, read) };
	// Bound class descent by the same dotted-name limit as direct lookups.
	if (depth >= maxSymbolParts) return object;
	if (module) object.completeBindings = true;
	let init, fallbacks, pending, getter;
	for (const { item, typeOnly } of statements(node, read, object, branches)) {
		const members = typeOnly ? (fallbacks ??= new Map()) : object.members;
		let guarded;
		if (
			module &&
			(item.name === 'StatementGroup' || (item.name.endsWith('Statement') && item.getChild('Body')))
		)
			guarded = guardedImports(item, read, owner, object);
		if (module && item.name === 'ImportStatement') {
			imports(item, read, owner, object, { topLevel: true });
			continue;
		}
		if (module && !knownBindings(item, read, object, guarded)) {
			object.completeBindings = false;
			for (const name of guarded?.names ?? []) (object.shadowed ??= new Set()).add(name);
		}
		if (
			module
				? singleAssignment(item)
				: item.name === 'AssignStatement' && item.firstChild.name === 'VariableName'
		) {
			const name = read(item.firstChild);
			object.imports?.delete(name);
			if (typeOnly && !specialName.test(name)) continue;
			if (name === '__all__' && module) {
				readExports(item, read, object);
			} else {
				if (module && preservesClass(item, read, object, name)) continue;
				if (module && item.parent.name === 'Body') {
					const member = runtimeFunction(item, read, name, object);
					if (member) {
						(pending ??= new Map()).set(name, { member });
						continue;
					}
				}
				const field = attribute(name, item, read);
				if (field) members.set(name, field);
				// Even an undocumented assignment like __hash__ = None
				// takes precedence over type-only and inherited declarations.
				else if (!typeOnly) (object.shadowed ??= new Set()).add(name);
			}
			continue;
		}
		if (module && changesExports(item, read)) object.dynamicExports = true;
		const def = guarded?.definition ?? (item.name === 'DecoratedStatement' ? item.lastChild : item);
		if (def?.name !== 'FunctionDefinition' && def?.name !== 'ClassDefinition') continue;
		if (typeOnly && def.name === 'ClassDefinition') continue;
		const id = def.getChild('VariableName');
		const body = def.getChild('Body');
		if (!body || !id || body.firstChild?.name !== ':') continue;
		const name = read(id);
		if (typeOnly && !specialName.test(name)) continue;
		if (invalidDeclaration(def)) continue;
		const header = functionHeader(def, body, read);
		if (header.signature.length > 16384) {
			if (module) object.completeBindings = false;
			continue;
		}
		if (!typeOnly && !module && name === '__init__' && def.name === 'FunctionDefinition')
			init = def;
		const start = body.firstChild.nextSibling;
		const child =
			def.name === 'ClassDefinition'
				? declarations(start, read, depth + 1)
				: { doc: docstring(start, read) };
		if (child.members) child.bases = classBases(def, read);
		// A property's signature and documentation belong to the getter.
		if (
			members.has(name) &&
			item.name === 'DecoratedStatement' &&
			item.getChildren('Decorator').some((decorator) => {
				const parts = decorator.getChildren('VariableName');
				return (
					parts.length === 2 &&
					read(parts[0]) === name &&
					['setter', 'deleter'].includes(read(parts[1]))
				);
			})
		)
			continue;
		const member = { ...child, ...header };
		if (module && item === def && returnsInput(def, body, read)) member.returnsInput = true;
		if (module && name === '__getattr__')
			getter =
				item === def && def.name === 'FunctionDefinition' && !members.has(name)
					? { def, member }
					: undefined;
		if (guarded?.definition)
			(pending ??= new Map()).set(name, { imported: members.get(name), member });
		else members.set(name, member);
	}
	// A later assignment or deletion can still invalidate the fallback or alias.
	for (const [name, { imported, member }] of pending ?? [])
		if (
			object.members.get(name) === imported &&
			!object.shadowed?.has(name) &&
			!object.unknownStars
		)
			object.members.set(name, member);
	if (getter && object.members.get('__getattr__') === getter.member)
		lazyAttributes(getter.def, read, owner, object);
	if (init) instanceAttributes(init, object, read);
	for (const [name, member] of fallbacks ?? []) {
		if (
			!object.members.has(name) &&
			!object.shadowed?.has(name) &&
			isDocumentedSpecial(name, member)
		)
			object.members.set(name, member);
	}
	return object;
}

function parseModule(text, parts, isPackage, pythonPackages) {
	const read = (node) => text.slice(node.from, node.to);
	const tree = parser.parse(text);
	// Only a detected or configured root makes another package local.
	// Never fall back to a similarly named file in the Markdown tree.
	const owner = {
		path: isPackage ? parts : parts.slice(0, -1),
		isLocal: ([name]) => name === parts[0] || pythonPackages.has(name)
	};
	const branches = new Map();
	const first = tree.topNode.firstChild;
	const result = declarations(first, read, parts.length, owner, branches);
	result.module = parts;
	result.isLocal = owner.isLocal;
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
		if (relative && tail.length && owner.path.length) return [...owner.path, name].join('.');
	}
	function bind(value, qualified, scope = qualify) {
		value.qualified = qualified;
		// Class bases use the enclosing scope. The class docstring and its
		// members can also refer to a nested class by its local name.
		value.qualifySignature = scope;
		value.qualify = scope;
		if (!value.members) return;
		if (!value.module) {
			value.sourceModule = result;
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
	if (result.dynamicExports) {
		// An unknown spread or mutation can invalidate an earlier literal list.
		if (result.exports) result.exports = new Set();
		result.exportPlan = exportPlan(moduleStatements(first, read, null, branches), read, result);
	}
	return result;
}

// Python's C3 merge picks the first head which occurs in no remaining tail.
// Consume copies so a shared ancestor's cached order stays intact.
function mergeBases(value, orders, bases) {
	const lists = [...orders.map((order) => [...order]), bases];
	const result = [value];
	while (lists.some((list) => list.length)) {
		const next = lists.find(([head]) => head && !lists.some((list) => list.includes(head, 1)))?.[0];
		if (!next || result.length >= maxHierarchy) return;
		result.push(next);
		for (const list of lists) if (list[0] === next) list.shift();
	}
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
	const limits = new Map();
	const plans = new Map();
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
		// Metadata and rendering share a reader. Charge each file once per
		// article, even on a shared parse cache hit. A denied read costs nothing.
		if (input.invalid) return;
		if (!input.included) {
			if (size > maxModuleBytes) {
				limits.set(parts.join('.'), maxModuleBytes / MiB + ' MiB per Python file');
				return;
			}
			if (bytes + size > maxArticleBytes) {
				limits.set(parts.join('.'), maxArticleBytes / MiB + ' MiB of Python source per article');
				return;
			}
			bytes += size;
		}
		const key = absolute + '\0' + parts.join('.');
		if (!pythonModules.has(key)) {
			const data = readFileSync(absolute);
			if (!isUtf8(data) || data.includes(0)) {
				input.invalid = true;
				return;
			}
			const isPackage = path.basename(file) === '__init__.py';
			const value = parseModule(data.toString(), parts, isPackage, pythonPackages);
			if (isPackage) value.directory = path.dirname(absolute);
			pythonModules.set(key, value);
		}
		const module = pythonModules.get(key);
		input.included = true;
		input.guardPackages = module.guardPackages;
		return module;
	}

	// Only read dependent export lists for member discovery or wildcard
	// lookup. Naming one declaration must not load unrelated modules.
	function listing(value, depth = 0) {
		if (!value?.exportPlan || depth >= maxReexports) return value;
		// Resolved lists depend on this article's files and available bytes.
		// Never write them to the shared declaration cache.
		const planKey = value.qualified + ':' + depth;
		if (!plans.has(planKey)) plans.set(planKey, expandExports(value, depth) ?? value);
		return plans.get(planKey);
	}

	function expandExports(value, depth) {
		const names = new Set();
		let remaining = 2048;
		for (const item of value.exportPlan.list) {
			if (typeof item === 'string') {
				if (--remaining < 0) return;
				names.add(item);
			} else {
				if (!value.isLocal(item) || !validPythonSymbol(item)) return;
				const source = listing(load(item), depth + 1);
				if (!source?.wildcardExports || source.dynamicExports) return;
				remaining -= source.wildcardExports.size;
				if (remaining < 0) return;
				for (const name of source.wildcardExports) names.add(name);
			}
		}
		if (value.exportPlan.inferred) return { ...value, candidates: names };
		if (value.exportPlan.partial) return { ...value, exports: names };
		return { ...value, exports: names, wildcardExports: names, dynamicExports: false };
	}

	// Only follow explicit local module paths. Record every
	// source, even one that currently excludes the requested name.
	function wildcardSources(parent, stars = parent.stars) {
		const sources = [];
		for (const parts of stars.values()) {
			if (!parent.isLocal(parts) || !validPythonSymbol(parts)) return;
			if (parts.length === 1 && parts[0] === parent.module[0]) return;
			const source = listing(load(parts));
			if (!source || source.qualified === parent.qualified || source.dynamicExports) return;
			sources.push(source);
		}
		return sources;
	}

	// A conditional wildcard can compete for a name, but never supplies it.
	// Only complete local export lists can prove a name absent on every path.
	const conditionalNames = new Map();
	function possibleExports(parent) {
		const sources = wildcardSources(parent, parent.conditionalStars);
		if (!sources) return;
		const names = new Set();
		for (const source of sources) {
			if (!source.wildcardExports || source.unknownStars || source.conditionalStars) return;
			for (const key of source.wildcardExports) {
				names.add(key);
				if (names.size > 2048) return;
			}
		}
		return names;
	}

	function mayOverride(parent, name) {
		if (!parent.conditionalStars) return false;
		if (!conditionalNames.has(parent)) conditionalNames.set(parent, possibleExports(parent));
		return conditionalNames.get(parent)?.has(name) ?? true;
	}

	// Cache per page and remaining depth. Shared branches in a graph of
	// wildcard imports should be traversed only once per lookup depth.
	const wildcards = new Map();
	const bindings = new Map();
	function sourcesFor(parent) {
		if (!wildcards.has(parent)) wildcards.set(parent, wildcardSources(parent));
		return wildcards.get(parent);
	}

	// Gather candidates only. A module listing still resolves each selected
	// name individually, so it cannot bypass ambiguity or visibility checks.
	// Visit shared sources at their shortest distance from the directive.
	function inferredNames(parent) {
		const names = new Set();
		if (parent.candidates) {
			for (const name of parent.candidates) {
				if (name.startsWith('_') || parent.members.has(name)) continue;
				if (validPythonSymbol([...parent.module, name])) names.add(name);
			}
			return names;
		}
		// In an initializer without an export list, direct local imports
		// form the package API. Ordinary modules also import implementation
		// dependencies, and wildcard listings have their own candidate set.
		if (!parent.stars && parent.directory && !parent.unknownStars && !parent.wildcardExports) {
			for (const [name, member] of parent.members) {
				if (
					(!member.direct && !member.guarded) ||
					name.startsWith('_') ||
					!parent.isLocal(member.alias)
				)
					continue;
				if (!validPythonSymbol([...parent.module, name]) || parent.shadowed?.has(name)) continue;
				if (member.alias.join('.') === parent.qualified + '.' + name) continue;
				names.add(name);
				if (names.size > 2048) return;
			}
			return names;
		}
		const pending = new Map([[parent, 0]]);
		for (const [module, depth] of pending) {
			if (!module.stars || module.wildcardExports || module.unknownStars || depth >= maxReexports)
				continue;
			for (const source of sourcesFor(module) ?? []) {
				if (pending.has(source)) continue;
				pending.set(source, depth + 1);
				for (const name of source.wildcardExports ?? source.members.keys()) {
					if (name.startsWith('_') || parent.members.has(name)) continue;
					if (!validPythonSymbol([...parent.module, name])) continue;
					names.add(name);
					if (names.size > 2048) return;
				}
			}
		}
		return names;
	}

	function wildcardMember(parent, name, depth = 0, local = false) {
		if (
			depth >= maxReexports ||
			parent.unknownStars ||
			parent.shadowed?.has(name) ||
			mayOverride(parent, name)
		)
			return;
		// The importing module's __all__ controls public re-exports, not
		// which names are in scope for its own class definitions.
		if (!local) {
			const names = listing(parent).exports;
			if (names ? !names.has(name) : name.startsWith('_')) return;
		}
		const key = parent.qualified + '.' + name + ':' + depth;
		if (!bindings.has(key)) bindings.set(key, selectWildcard(parent, name, depth + 1));
		return bindings.get(key);
	}

	// A named import specifies its module exactly. Looking up the entire
	// dotted path could select a sibling file instead of the declaration,
	// or reinterpret a missing module as a class in its parent.
	function exportedBinding(source, name, depth) {
		if (source.shadowed?.has(name) || source.unknownStars || mayOverride(source, name)) return;
		const member = source.members.get(name);
		let next;
		if (member?.alias) {
			const parts = member.alias;
			if (depth >= maxReexports || !source.isLocal(parts) || !validPythonSymbol(parts)) return;
			const owner = load(parts.slice(0, -1));
			if (!owner) return;
			next = exportedBinding(owner, parts.at(-1), depth + 1);
			if (!next) return;
		} else if (member) return { member };
		else if (source.stars) {
			next = wildcardMember(source, name, depth, true);
			if (!next) return next;
		} else return null;
		return { member: next.member, via: [source.qualified + '.' + name, ...(next.via ?? [])] };
	}

	// null proves absence. An unknown, ambiguous or incomplete branch
	// returns undefined and must invalidate matches from its siblings.
	function selectWildcard(parent, name, depth) {
		const sources = sourcesFor(parent);
		if (!sources) return;
		let found = null;
		let aliases;
		for (const source of sources) {
			if (source.wildcardExports ? !source.wildcardExports.has(name) : name.startsWith('_'))
				continue;
			const binding = exportedBinding(source, name, depth);
			if (binding === undefined) return;
			if (binding === null) {
				if (source.wildcardExports || !source.completeBindings) return;
				continue;
			}
			if (!found) {
				found = binding;
				continue;
			}
			// Parsed declarations are shared within a compilation. Two paths
			// to the same object agree, even through different public names.
			// Merge paths locally so other cached lookups keep their own aliases.
			if (found.member !== binding.member) return;
			aliases ??= new Set(found.via);
			for (const alias of binding.via ?? []) aliases.add(alias);
			if (aliases.size > 2048) return;
		}
		return aliases ? { member: found.member, via: [...aliases] } : found;
	}

	// Use the declaring module's bindings even for a re-exported subclass.
	// External bases contribute no members. An unresolved local base can
	// change precedence, so never guess the order of the remaining classes.
	function baseClass(value, [head, ...tail]) {
		const source = value.sourceModule;
		const imported = source.imports?.get(head);
		const qualified = value.qualifySignature([head, ...tail].join('.'));
		if (!imported && source.shadowed?.has(head)) return;
		if (!qualified && !imported) {
			if (source.stars && !tail.length && head !== 'object')
				return wildcardMember(source, head, 0, true)?.member;
			// A bare, unbound name may be a builtin such as object or dict.
			return null;
		}
		const parts = imported ? [...imported, ...tail] : qualified.split('.');
		if (!source.isLocal(parts)) return null;
		if (!tail.length && parts[0] !== source.module[0] && source.members.get(head)?.alias)
			return exportedBinding(source, head, 0)?.member;
		// A local class takes precedence over a same-named sibling file.
		if (!imported && qualified.startsWith(source.qualified + '.')) {
			let local = source;
			for (const part of parts.slice(source.module.length)) local = local?.members?.get(part);
			if (local && !local.alias) return local;
		}
		return resolve(parts, undefined, 0, false);
	}

	function methodOrder(value, orders, depth = 0) {
		if (depth >= maxHierarchy || !value.bases) return;
		if (orders.has(value)) return orders.get(value);
		// A lookup that returns to this class before the merge is a cycle.
		orders.set(value, undefined);
		const bases = [];
		const parents = [];
		for (const parts of value.bases) {
			const base = baseClass(value, parts);
			if (base === null) continue;
			if (!base?.members || base.module) return;
			const parent = methodOrder(base, orders, depth + 1);
			if (!parent) return;
			bases.push(base);
			parents.push(parent);
		}
		const result = mergeBases(value, parents, bases);
		orders.set(value, result);
		return result;
	}

	function inheritedMembers(value) {
		const lineage = methodOrder(value, new Map());
		if (!lineage) return;
		const inherited = new Map();
		const taken = new Set();
		for (const base of lineage) {
			for (const [name, member] of base.members) {
				if (base !== value && !taken.has(name)) inherited.set(name, member);
				taken.add(name);
			}
			for (const name of base.shadowed ?? []) taken.add(name);
		}
		return inherited;
	}

	// Record only the intermediate names on this lookup's path. Never add
	// them to the shared declaration, which may have other public names.
	function resolve(parts, via, depth = 0, inherit = true) {
		if (depth > maxReexports || !validPythonSymbol(parts)) return;
		// Prefer the longest module prefix, then follow the remaining names
		// through declared classes and their members.
		for (let i = parts.length; i >= 1; i--) {
			let value = load(parts.slice(0, i));
			if (value === null) continue;
			if (!value) return;
			let inheritedAs;
			for (let j = i; j < parts.length; j++) {
				const name = parts[j];
				let member = value.members?.get(name);
				if (member?.alias && mayOverride(value, name)) return;
				// Crossing a package boundary requires an exact import binding,
				// including for a direct reference to a nested class member.
				const crossPackage = member?.alias && member.alias[0] !== parts[0];
				if (crossPackage || member?.guarded || (!member && value.stars)) {
					const binding = listedMember(value, name, depth);
					if (!binding) return;
					member = binding.member;
					if (depth) via?.push(parts.join('.'));
					for (const alias of binding.via ?? [])
						via?.push([alias, ...parts.slice(j + 1)].join('.'));
				}
				if (!member && inherit && value.sourceModule) {
					member = inheritedMembers(value)?.get(name);
					inheritedAs ??= [value.qualified, ...parts.slice(j)].join('.');
				}
				value = member;
				if (!value) return;
				if (value.alias) {
					if (depth) via?.push(parts.join('.'));
					return resolve([...value.alias, ...parts.slice(j + 1)], via, depth + 1, inherit);
				}
			}
			return inheritedAs ? { ...value, inheritedAs } : value;
		}
	}
	function listedMember(parent, name, depth = 0) {
		if (!parent.members.get(name)?.alias) return wildcardMember(parent, name, depth);
		const binding = exportedBinding(parent, name, depth);
		// The renderer already records the public name itself.
		if (binding) return { member: binding.member, via: binding.via.slice(1) };
	}

	return { resolve, submodules, listing, inferredNames, listedMember, inheritedMembers, limits };
}
