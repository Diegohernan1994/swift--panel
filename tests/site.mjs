import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, extname, sep } from 'node:path';
import { onRequest as opsRouter } from '../functions/api/ops/[[route]].js';

export async function createLocalBindings({ persistPath = '', schema = null } = {}) {
  const mfOpts = convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response(null, { status: 404 }); } }',
    d1Databases: ['DB'],
    r2Buckets: ['FILES'],
    compatibilityDate: '2025-10-01',
    host: '127.0.0.1',
    cf: false,
    ...(persistPath
      ? {
          d1Persist: resolve(persistPath, 'd1'),
          r2Persist: resolve(persistPath, 'r2'),
        }
      : {}),
  });

  const mf = new Miniflare({
    ...mfOpts,
    telemetry: { enabled: false },
    enableDevRegistry: false,
  });

  try {
    const db = await mf.getD1Database('DB');
    const filesBucket = await mf.getR2Bucket('FILES');
    const sql = schema ?? (await readFile(new URL('../ops-d1-schema.sql', import.meta.url), 'utf8'));
    const statements = sql
      .replace(/--.*/g, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    for (let i = 0; i < statements.length; i += 12) {
      await db.batch(statements.slice(i, i + 12).map((s) => db.prepare(s)));
    }
    return { db, filesBucket, stop: () => mf.dispose() };
  } catch (err) {
    await mf.dispose();
    throw err;
  }
}

export function dispatchApi(request, env) {
  const pathname = new URL(request.url).pathname;
  const parts = pathname.split('/').filter(Boolean); // ['api', 'ops', ...]
  if (parts[0] === 'api' && parts[1] === 'ops') {
    const route = parts.slice(2).map(decodeURIComponent);
    return opsRouter({ request, env, params: { route } });
  }
  return new Response(JSON.stringify({ ok: false, error: 'Not found' }), { status: 404 });
}

export async function launchOpsServer({
  output = 'dist',
  port = 0,
  persistPath = '',
  envOverrides = {},
} = {}) {
  const { db, filesBucket, stop } = await createLocalBindings({ persistPath });
  const dir = resolve(output);

  const mimeMap = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.apk': 'application/vnd.android.package-archive',
  };

  let origin = 'http://127.0.0.1';

  const server = createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url, origin);
      const pathname = parsedUrl.pathname;

      if (pathname.startsWith('/api/')) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(origin + req.url, {
          method: req.method,
          headers: req.headers,
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        });
        const response = await dispatchApi(request, {
          DB: db,
          FILES: filesBucket,
          DISABLE_OUTBOUND_PUSH: '1',
          ...envOverrides,
        });
        const hdrs = {};
        response.headers.forEach((val, key) => {
          hdrs[key] = val;
        });
        res.writeHead(response.status, hdrs);
        return res.end(Buffer.from(await response.arrayBuffer()));
      }

      const relPath = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
      const target = resolve(dir, '.' + relPath);
      if (target !== dir && !target.startsWith(dir + sep)) {
        res.writeHead(403);
        return res.end('Forbidden');
      }
      const st = await stat(target);
      const file = st.isDirectory() ? resolve(target, 'index.html') : target;
      const bytes = await readFile(file);

      res.setHeader('Content-Type', mimeMap[extname(file).toLowerCase()] || 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'"
      );
      res.end(bytes);
    } catch (err) {
      res.statusCode = err?.code === 'ENOENT' ? 404 : 500;
      res.end('Not found');
    }
  });

  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  origin = `http://127.0.0.1:${server.address().port}`;

  return {
    origin,
    db,
    filesBucket,
    stop: async () => {
      server.close();
      server.closeAllConnections?.();
      await stop();
    },
  };
}
