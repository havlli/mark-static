#!/usr/bin/env node
import path from 'node:path';
import siteConfig from '../markstatic.config.js';
import { importWarning, summarizeImport } from '../src/lib/server/import-report.js';
import { assertValid, compileDocs } from './compile-docs.mjs';

try {
	const rootDir = path.resolve(import.meta.dirname, '..');
	const contentDir = siteConfig.content?.dir ?? 'static/content';
	const compiled = await compileDocs({
		rootDir,
		config: siteConfig,
		contentDir
	});
	const { manifest, errors, warnings } = compiled;
	const warning = importWarning(summarizeImport(path.resolve(rootDir, contentDir), compiled));
	if (warning) warnings.push(warning);
	assertValid([...errors, ...warnings]);
	console.log(`Checked ${manifest.pages.length} documentation pages.`);
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
