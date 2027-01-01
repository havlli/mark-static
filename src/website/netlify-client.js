import { publicClientId } from './netlify-oauth.js';

// The homepage marker and the popup must describe the same build.
export const clientId = publicClientId(import.meta.env.VITE_NETLIFY_CLIENT_ID);
