// Describe the parts of a computed __all__ without importing or calling Python.
// Strings are public names. Arrays are paths to explicitly imported modules.
// Resolution belongs to the article reader, which tracks files and limits.
const limit = 2048;

function parts(node) {
	const items = [];
	for (let child = node.firstChild.nextSibling; child?.nextSibling; child = child.nextSibling) {
		if (child.name !== ',' && child.name !== 'Comment') items.push(child);
	}
	return items;
}

function string(node, read) {
	if (node?.name === 'String') return /^[ru]?(["'])([a-zA-Z_]\w*)\1$/i.exec(read(node))?.[2];
}

function literalNames(node, read) {
	if (!['TupleExpression', 'ArrayExpression'].includes(node?.name)) return;
	const names = parts(node).map((part) => string(part, read));
	if (names.length <= limit && names.every(Boolean)) return names;
}

function modulePath(name, source) {
	const alias = source.members.get(name);
	if (alias) return alias.direct && !source.shadowed?.has(name) ? alias.alias : undefined;
	const imported = source.imports?.get(name);
	if (imported) return imported;
	if (source.shadowed?.has(name)) return;
	// A package can refer to a direct child after importing its contents.
	return source.stars?.get(source.qualified + '.' + name);
}

// [name for module in (first, second) for name in module.__all__]
// Require both loop variables to be used unchanged, without filters.
function comprehension(items, read, source) {
	if (items.length !== 9) return;
	const [name, outer, module, from, sequence, inner, binding, of, access] = items;
	if (
		outer.name !== 'for' ||
		inner.name !== 'for' ||
		from.name !== 'in' ||
		of.name !== 'in' ||
		module.name !== 'VariableName' ||
		binding.name !== 'VariableName' ||
		name.name !== 'VariableName' ||
		read(name) !== read(binding) ||
		!['TupleExpression', 'ArrayExpression'].includes(sequence.name) ||
		access.name !== 'MemberExpression' ||
		read(access.firstChild) !== read(module) ||
		read(access.lastChild) !== '__all__'
	)
		return;
	const modules = parts(sequence);
	if (modules.length > limit || modules.some((part) => part.name !== 'VariableName')) return;
	const paths = modules.map((part) => modulePath(read(part), source));
	if (paths.every(Boolean)) return paths;
}

// A flattening helper over a literal list of local wildcard imports supplies
// candidates only. Its result cannot prove what a downstream star excludes.
function aggregate(node, read, source, sequences) {
	if (
		read(node.firstChild) !== 'lcat' ||
		source.imports?.get('sys')?.join('.') !== 'sys' ||
		source.members.has('sys') ||
		source.members.has('lcat') ||
		source.shadowed?.has('lcat')
	)
		return;
	const args = parts(node.lastChild);
	const [access, loop, variable, keyword, sequence] = args;
	if (
		args.length !== 5 ||
		loop.name !== 'for' ||
		variable.name !== 'VariableName' ||
		keyword.name !== 'in' ||
		access.name !== 'MemberExpression' ||
		read(access.lastChild) !== '__all__'
	)
		return;
	const lookup = access.firstChild;
	if (
		lookup.name !== 'MemberExpression' ||
		read(lookup.firstChild) !== 'sys.modules' ||
		lookup.lastChild.name !== 'Subscript'
	)
		return;
	const [index, extra] = parts(lookup.lastChild);
	if (
		extra ||
		index?.name !== 'BinaryExpression' ||
		read(index.firstChild.nextSibling) !== '+' ||
		index.firstChild.name !== 'String' ||
		read(index.lastChild) !== read(variable)
	)
		return;
	const prefix = read(index.firstChild);
	if (prefix !== '"' + source.qualified + '."' && prefix !== "'" + source.qualified + ".'") return;
	const names =
		sequence.name === 'VariableName' ? sequences.get(read(sequence)) : literalNames(sequence, read);
	if (!names || !names.every((name) => typeof name === 'string')) return;
	const modules = names.map((name) => source.stars?.get(source.qualified + '.' + name));
	if (modules.every(Boolean)) return modules;
}

function addition(item, read, sequence) {
	const target = item.firstChild;
	if (
		item.name === 'UpdateStatement' &&
		read(target) === '__all__' &&
		read(target.nextSibling) === '+=' &&
		target.nextSibling.nextSibling?.from === item.lastChild.from
	)
		return sequence(item.lastChild);
	if (item.name !== 'ExpressionStatement' || target?.name !== 'CallExpression') return;
	const [arg, extra] = parts(target.lastChild);
	if (!arg || extra) return;
	const method = read(target.firstChild);
	if (method === '__all__.extend') return sequence(arg);
	if (method === '__all__.append' && string(arg, read)) return [string(arg, read)];
}

export function exportPlan(script, read, module) {
	// Track helper bindings locally. A use outside a recognized expression
	// may mutate a saved list or replace an imported module.
	const source = { ...module, imports: new Map(module.imports) };
	const sequences = new Map();
	let list;
	for (const [name, binding] of source.members) {
		if (!binding.direct || binding.alias.at(-1) !== '__all__') continue;
		const path = binding.alias.slice(0, -1);
		if (name === '__all__') list = [path];
		else if (!source.shadowed?.has(name)) sequences.set(name, [path]);
	}
	let inferred = false;
	let partial = false;
	let shared;
	function expression(node, depth = 0) {
		if (!node || depth > 24) return;
		const nested = (child) => expression(child, depth + 1);
		switch (node.name) {
			case 'ParenthesizedExpression':
				return nested(node.firstChild.nextSibling);
			case 'VariableName': {
				const name = read(node);
				if (name === '__all__') return list;
				return sequences.get(name);
			}
			case 'MemberExpression': {
				if (node.firstChild.name !== 'VariableName' || read(node.lastChild) !== '__all__') return;
				const path = modulePath(read(node.firstChild), source);
				if (path) return [path];
				return;
			}
			case 'BinaryExpression': {
				if (read(node.firstChild.nextSibling) !== '+') return;
				const left = nested(node.firstChild);
				const right = nested(node.lastChild);
				if (left && right && left.length + right.length <= limit) return left.concat(right);
				return;
			}
			case 'CallExpression': {
				const name = read(node.firstChild);
				if (
					!['list', 'tuple'].includes(name) ||
					source.members.has(name) ||
					source.shadowed?.has(name)
				)
					return;
				const args = parts(node.lastChild);
				if (args.length === 0) return [];
				if (args.length === 1) return nested(args[0]);
				return comprehension(args, read, source);
			}
			case 'ArrayComprehensionExpression':
			case 'ComprehensionExpression':
				return comprehension(parts(node), read, source);
			case 'TupleExpression':
			case 'ArrayExpression': {
				const items = parts(node);
				const result = [];
				for (let i = 0; i < items.length; i++) {
					if (items[i].name === '*') {
						const spread = nested(items[++i]);
						if (!spread || spread.length + result.length > limit) return;
						result.push(...spread);
					} else {
						const name = string(items[i], read);
						if (!name || result.length >= limit) return;
						result.push(name);
					}
				}
				return result;
			}
		}
	}

	for (let item = script.firstChild; item; item = item.nextSibling) {
		const target = item.firstChild;
		if (!target) continue;
		if (item.name === 'ImportStatement') continue;
		const assignment = item.name === 'AssignStatement' && target.name === 'VariableName';
		const value = assignment && item.getChild('AssignOp')?.nextSibling;
		const helpers = new Set();
		const guarded = list && (item.name === 'TryStatement' || item.name === 'IfStatement');
		let touches = false,
			invalid = false;
		item.cursor().iterate((child) => {
			if (child.name === 'Body' && child.node.parent.name === 'FunctionDefinition') return false;
			// Optional additions leave existing exports in place. The known
			// subset cannot rule out other names in a downstream wildcard.
			if (
				guarded &&
				child.type.is('Statement') &&
				addition(child.node, read, (arg) => literalNames(arg, read))
			) {
				partial = true;
				return false;
			}
			if (child.type.isError) invalid = true;
			if (child.name !== 'VariableName' && child.name !== 'PropertyName') return;
			const name = read(child);
			if (name === '__all__') touches = true;
			else if (child.name === 'VariableName' && (sequences.has(name) || source.imports.has(name)))
				helpers.add(name);
		});
		if (helpers.has(shared)) return;
		if (!touches) {
			for (const name of helpers) {
				sequences.delete(name);
				source.imports.delete(name);
			}
			if (assignment && !invalid && value && !value.nextSibling) {
				const names = literalNames(value, read);
				if (names) sequences.set(read(target), names);
			}
			continue;
		}
		if (invalid || inferred) return;
		if (assignment && read(target) === '__all__' && value && !value.nextSibling) {
			if (value.name === 'CallExpression') {
				const modules = aggregate(value, read, source, sequences);
				if (modules) {
					inferred = true;
					list = modules;
					continue;
				}
			}
			// A direct alias can be mutated through either name.
			shared = value.name === 'VariableName' && read(value) !== '__all__' ? read(value) : undefined;
			list = expression(value);
			if (!list) return;
			continue;
		}
		if (!list) return;
		const add = addition(item, read, expression);
		if (!add || list.length + add.length > limit) return;
		list = list.concat(add);
	}
	if (list) return { list, inferred, partial };
}
