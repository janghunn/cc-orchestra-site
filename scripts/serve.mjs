// Minimal static file server for local QA. Binds 127.0.0.1 on an ephemeral port by default.
// CLI: node scripts/serve.mjs [DIR] [--port N] [--prefix /PATH/]   (DIR defaults to $DIST or dist)
// API: const s = await startServer(dir); s.url ('http://127.0.0.1:<port>/'); await s.close();
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withLock } from '../kit/vendor.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export async function startServer(dir, { port = 0, prefix = '/' } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('invalid port');
  if (!/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(prefix)) throw new Error('prefix must be a slash-delimited path ending in /');
  const host = '127.0.0.1';
  const source = path.resolve(dir);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-serve-'));
  const root = path.join(scratch, 'dist');
  const cleanup = () => fs.rmSync(scratch, { recursive: true, force: true });
  try {
    withLock(source, 'shared', () => {
      if (!fs.existsSync(path.join(source, 'index.html'))) throw new Error(`no index.html in ${dir}`);
      fs.cpSync(source, root, { recursive: true });
    });
  } catch (error) {
    cleanup();
    throw error;
  }
  const server = http.createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      res.writeHead(400).end('bad request');
      return;
    }
    if (!pathname.startsWith(prefix)) {
      res.writeHead(404).end('not found');
      return;
    }
    if (pathname.includes('\0')) {
      res.writeHead(400).end('bad request');
      return;
    }
    const file = path.join(root, pathname.slice(prefix.length));
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    let target = file;
    let st = fs.statSync(target, { throwIfNoEntry: false });
    if (st?.isDirectory()) {
      if (!pathname.endsWith('/')) {
        const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
        res.writeHead(301, { Location: pathname + '/' + q }).end();
        return;
      }
      target = path.join(target, 'index.html');
      st = fs.statSync(target, { throwIfNoEntry: false });
    }
    if (!st?.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not found');
      return;
    }
    const realTarget = fs.realpathSync(target);
    if (!realTarget.startsWith(root + path.sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(realTarget).on('error', (error) => res.destroy(error)).pipe(res);
  });
  const sockets = new Set();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  return new Promise((resolve, reject) => {
    server.once('error', (error) => {
      cleanup();
      reject(error);
    });
    server.listen(port, host, () => {
      const { port: p } = server.address();
      resolve({
        url: `http://${host}:${p}${prefix}`,
        port: p,
        close: () =>
          new Promise((r) => {
            for (const s of sockets) s.destroy();
            server.close(() => { cleanup(); r(); });
          }),
      });
    });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const options = {};
  let dir;
  while (args.length) {
    const arg = args.shift();
    if (arg === '--port' && args.length) options.port = /^\d+$/.test(args[0]) ? Number(args.shift()) : NaN;
    else if (arg === '--prefix' && args.length) options.prefix = args.shift();
    else if (!arg.startsWith('-') && dir === undefined) dir = arg;
    else throw new Error('usage: serve.mjs [DIR] [--port N] [--prefix /PATH/]');
  }
  dir ||= process.env.DIST || 'dist';
  const s = await startServer(dir, options);
  console.log(`serving ${dir} at ${s.url} (Ctrl-C to stop)`);
  const stop = async () => {
    await s.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
