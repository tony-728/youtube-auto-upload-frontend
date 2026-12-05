import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const frontend = new URL('../', import.meta.url);
const resources = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/api.js', ['api.js', 'text/javascript; charset=utf-8']],
  ['/drafts.js', ['drafts.js', 'text/javascript; charset=utf-8']],
  ['/thumbnails.js', ['thumbnails.js', 'text/javascript; charset=utf-8']],
  ['/review.js', ['review.js', 'text/javascript; charset=utf-8']],
  ['/queue.js', ['queue.js', 'text/javascript; charset=utf-8']],
]);

createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  const [path] = request.url.split('?', 1);
  const resource = resources.get(path);
  if (!resource) {
    response.writeHead(404).end();
    return;
  }

  const [filename, contentType] = resource;
  try {
    const content = await readFile(new URL(filename, frontend));
    response.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
    }).end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
  }
}).listen(4173, '127.0.0.1');
