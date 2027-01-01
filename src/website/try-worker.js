import { readerSession } from './try-session.js';
import blocks from '../lib/markdown/blocks.css?raw';
import tabs from '../lib/markdown/tabs.js?raw';
import css from './try-reader.css?raw';
import script from './try-reader.js?raw';

// The offline module uses the same self-contained tab controls as CLI sites.
const handle = readerSession(css + '\n' + blocks, tabs + '\n' + script, undefined, (progress) =>
	globalThis.postMessage({ progress })
);
globalThis.onmessage = async ({ data }) => globalThis.postMessage(await handle(data));
