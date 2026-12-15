// Serves the local preview of the cards (light and dark, at GitHub's README width).
// Run `npm run render` first, then `npm run preview` and open the link it prints.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4173;
const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml' };

createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const path = url === '/' ? '/data/preview.html' : url;
  const file = normalize(join(DIR, path));
  if (!file.startsWith(DIR)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found. Run npm run render first.');
  }
}).listen(PORT, '127.0.0.1', () => console.log(`preview: http://localhost:${PORT}/`));
