import fs from 'node:fs/promises';
import path from 'node:path';

const dir = path.resolve(process.env.REDUX_DOCS ?? '../redux/docs');
const notes = {};
for (const name of ['CoreApiNote', 'FundamentalsWarning', 'HandWrittenReducersNote']) {
	notes[name] = await fs.readFile(path.join(dir, 'components', '_' + name + '.mdx'), 'utf8');
}
const errors = JSON.parse(await fs.readFile(path.resolve(dir, '../errors.json'), 'utf8'));

export default {
	site: { name: 'Redux', repositoryUrl: 'https://github.com/reduxjs/redux' },
	content: { dir },
	staticMdx: true,
	imageRoot: '../website/static',
	plugins: [{ use: './plugins/redux.mjs', options: { notes, errors } }],
	redirects: { '/errors': 'api/errors.mdx' },
	externalLinks: {
		'toolkit/*': 'https://redux.js.org/toolkit/',
		'react-redux/*': 'https://redux.js.org/react-redux/',
		'reselect/*': 'https://redux.js.org/reselect/'
	},
	fallbackImageAlts: {
		'understanding/history-and-design/middleware.md': {
			'https://i.imgur.com/BjGBlES.png':
				'Console log showing a dispatched Redux action and the resulting state'
		}
	}
};
