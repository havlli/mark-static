#!/usr/bin/env node
import path from 'node:path';
import siteConfig from '../markstatic.config.js';
import { assertValid, compileDocs } from './compile-docs.mjs';

try {
	const { manifest, errors, warnings } = await compileDocs({
		rootDir: path.resolve(import.meta.dirname, '..'),
		config: siteConfig,
		contentDir: siteConfig.content?.dir ?? 'static/content'
	});
	assertValid([...errors, ...warnings]);
	console.log(`Checked ${manifest.pages.length} documentation pages.`);
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
