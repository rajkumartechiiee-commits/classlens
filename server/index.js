import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DB_PATH, openDatabase } from './db.js';
import { handleApiRequest } from './routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
]);

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'"
  );
}

export function createAppServer({ dbPath = DEFAULT_DB_PATH } = {}) {
  const db = openDatabase(dbPath);

  const server = http.createServer(async (req, res) => {
    applySecurityHeaders(res);
    const host = req.headers.host || '127.0.0.1';
    const url = new URL(req.url || '/', `http://${host}`);

    if (url.pathname.startsWith('/api/')) {
      return handleApiRequest(req, res, url, { db });
    }

    const rawRelPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    let decodedRel;
    try {
      decodedRel = decodeURIComponent(rawRelPath);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Bad request');
    }

    const resolvedPath = path.resolve(PUBLIC_DIR, decodedRel);
    if (
      resolvedPath.startsWith(PUBLIC_DIR + path.sep) &&
      fs.existsSync(resolvedPath) &&
      fs.statSync(resolvedPath).isFile()
    ) {
      const ext = path.extname(resolvedPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES.get(ext) || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      });
      return fs.createReadStream(resolvedPath).pipe(res);
    }

    if (!path.extname(decodedRel)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(path.join(PUBLIC_DIR, 'index.html')).pipe(res);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  });

  server.on('close', () => {
    try {
      db.close();
    } catch {
      // ignore if already closed
    }
  });

  return { server, db };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const port = Number(process.env.PORT || 3001);
  const host = process.env.HOST || '127.0.0.1';
  const { server } = createAppServer();
  server.listen(port, host, () => {
    console.log(`ClassLens running at http://${host}:${port}`);
    console.log('Seeded demo codes: DSA101 (live), DBMS2 (ended)');
    console.log('Seeded demo accounts:');
    console.log('  Faculty: faculty@classlens.local / Teach@123');
    console.log('  Student: student@classlens.local / Study@123');
  });
}
