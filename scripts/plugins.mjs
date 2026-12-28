import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function pluginEntries(plugins = []) {
	if (!Array.isArray(plugins)) throw new Error('plugins must be an array.');
	return plugins.map((entry) => {
		const { use, options = {} } = typeof entry === 'string' ? { use: entry } : (entry ?? {});
		const local = typeof use === 'string' && use.startsWith('./plugins/');
		if (
			typeof use !== 'string' ||
			(local
				? !/^\.\/plugins\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[cm]?js$/.test(use)
				: !/^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/.test(use))
		)
			throw new Error('Expected an installed plugin package or a module under ./plugins/: ' + use);
		if (!options || typeof options !== 'object' || Array.isArray(options))
			throw new Error('Expected an options object for ' + use);
		return { use, local, options };
	});
}

export async function loadPlugins(entries, root) {
	const require = createRequire(path.join(root, 'package.json'));
	const plugins = [];
	for (const { use, options } of pluginEntries(entries)) {
		try {
			const file = require.resolve(use);
			const plugin = (await import(/* @vite-ignore */ pathToFileURL(file).href)).default;
			const hooks = ['transformMarkdown', 'validatePage'];
			if (
				!hooks.some((hook) => plugin?.[hook] !== undefined) ||
				hooks.some((hook) => plugin[hook] !== undefined && typeof plugin[hook] !== 'function')
			)
				throw new Error(
					'Export a default object with transformMarkdown or validatePage functions.'
				);
			plugins.push({ use, options, plugin });
		} catch (error) {
			throw new Error('Cannot load plugin ' + use + ': ' + error.message, { cause: error });
		}
	}
	return plugins;
}

// Let import adapters replace directives and component markup without
// changing the examples that demonstrate those same constructs.
function mapUnfenced(source, transform) {
	const parts = [];
	let start = 0;
	let fence;
	for (const match of source.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)/gm)) {
		if (!fence) {
			if (match[1][0] === '`' && match[2].includes('`')) continue;
			parts.push(transform(source.slice(start, match.index)));
			start = match.index;
			fence = match[1];
		} else if (match[1].startsWith(fence) && !match[2].trim()) {
			const end = match.index + match[0].length;
			parts.push(source.slice(start, end));
			start = end;
			fence = undefined;
		}
	}
	const rest = source.slice(start);
	parts.push(fence ? rest : transform(rest));
	return parts.join('');
}

export async function runPlugins(context, hook, input, file) {
	const { version, locale } = context.edition;
	for (const { use, options, plugin } of context.plugins) {
		if (!plugin[hook]) continue;
		try {
			const result = await plugin[hook](
				hook === 'validatePage' ? globalThis.structuredClone(input) : input,
				{ file, version, locale, options, mapUnfenced }
			);
			if (hook === 'transformMarkdown') {
				if (typeof result !== 'string') throw new Error('Expected a Markdown string.');
				input = result;
			} else if (result != null) {
				const issues = Array.isArray(result) ? result : [result];
				if (issues.some((issue) => typeof issue !== 'string'))
					throw new Error('Expected a validation message or an array of messages.');
				if (issues.length) throw new Error(issues.join('\n'));
			}
		} catch (error) {
			throw new Error(file + ': ' + use + ' ' + hook + ': ' + error.message, { cause: error });
		}
	}
	return input;
}
