#!/usr/bin/env node
/**
 * Local preview server — a **zero-dependency** static file server.
 *
 * ## Why not just `python3 -m http.server`
 * It works, but you'd have to `npm run build` then change directory, and it doesn't know how "unbuilt" should behave.
 * This script `npm start` does it in one step: build → start server → print each page's address.
 *
 * ## Why emphasize "mimic GitHub Pages' directory semantics"
 * Static-site pitfalls are almost all in path resolution: trailing-slash addresses like `/eval.html/`,
 * the `index.html` fallback for a directory, which base relative paths resolve against — whatever server you preview
 * locally should have the **same semantics** as online, or problems like "works locally, blank online" can't be found.
 * So two rules are implemented explicitly here:
 *   · a directory request → that directory's `index.html`
 *   · not found → 404 (with a plain-language line saying where the entry page is)
 *
 * Deliberately **no** pretty URLs (`/eval` → `eval.html`): GitHub Pages doesn't do it,
 * and doing it locally would hide "the link is wrong but works locally" problems.
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildSite } from './build-site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.ico': 'image/x-icon',
};

/**
 * Resolve a URL path into a real file path under dist.
 * Returns null when "this address has no corresponding file".
 */
export function resolveRequest(distDir, urlPath) {
  let p = decodeURIComponent(String(urlPath).split(/[?#]/)[0]);
  if (!p.startsWith('/')) p = `/${p}`;
    // Normalize and block `..` traversal: after resolution it must still be inside distDir
  const target = path.normalize(path.join(distDir, p));
  if (target !== distDir && !target.startsWith(distDir + path.sep)) return null;
  return p.endsWith('/') ? path.join(target, 'index.html') : target;
}

async function main() {
  const { outDir, files } = await buildSite();
  const distDir = path.resolve(outDir);
  const port = Number(process.env.PORT || 8788);

  const server = http.createServer(async (req, res) => {
    const file = resolveRequest(distDir, req.url || '/');
    const notFound = (msg) => {
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        `<!doctype html><meta charset="utf-8"><title>404</title>` +
          `<body style="font:15px/1.6 system-ui;padding:40px;max-width:40em">` +
          `<h1 style="font-size:20px">404</h1><p>${msg}</p>` +
          `<p>首页在 <a href="/index.html">/index.html</a>，各趋势页都从那里进。</p></body>`
      );
    };
    if (!file) return notFound('这个地址越出了站点根目录。');

    try {
      const buf = await fs.readFile(file);
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
                // Deliberately no local caching: edit a file, refresh, and see it.
        // ★ Online is **not** like this: GitHub Pages adds its own cache headers to HTML and assets,
        //   so "local refresh updates" does not mean "online refresh updates" — when a deployment doesn't show new content,
        //   suspect the cache first, not the build (see the troubleshooting table in docs/deploy.md).
        'cache-control': 'no-cache',
      });
      res.end(buf);
    } catch {
      notFound(`没有这个文件：${file.slice(distDir.length) || '/'}`);
    }
  });

  server.listen(port, () => {
    console.log(`\n  本地预览已启动 · http://localhost:${port}`);
    console.log(`  单页站：中文 /index.html · 英文 /en/  —— 34 个榜单都在这一页上`);
    console.log(`  （产物在 dist/，共 ${files.length} 个文件；改源码后重新跑 npm start）\n`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`\n  ✗ ${e.message}\n`);
    process.exitCode = 1;
  });
}
