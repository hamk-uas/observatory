import { readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';

const mimeTypes = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function isWithin(root, target) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export function createApiDocsHandler(publicDir) {
  const docsRoot = resolve(publicDir, 'api');
  return async (request, response, next) => {
    const rawPath = (request.url ?? '/').split('?')[0];
    if (!rawPath.startsWith('/api/')) return next();

    try {
      const pathname = decodeURIComponent(rawPath);
      const target = resolve(docsRoot, pathname.slice('/api/'.length), pathname.endsWith('/') ? 'index.html' : '');
      if (!isWithin(docsRoot, target)) {
        response.statusCode = 403;
        response.end();
        return;
      }
      const [canonicalRoot, canonicalTarget] = await Promise.all([realpath(docsRoot), realpath(target)]);
      if (!isWithin(canonicalRoot, canonicalTarget)) {
        response.statusCode = 403;
        response.end();
        return;
      }
      const content = await readFile(canonicalTarget);
      response.setHeader('Content-Type', mimeTypes[extname(target)] ?? 'application/octet-stream');
      response.end(content);
    } catch (error) {
      if (error instanceof URIError) {
        response.statusCode = 400;
        response.end();
        return;
      }
      next();
    }
  };
}

export function serveApiDocs() {
  return {
    name: 'serve-api-docs',
    configureServer(server) {
      server.middlewares.use(createApiDocsHandler(server.config.publicDir));
    },
  };
}