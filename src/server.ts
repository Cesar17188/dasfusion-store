import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse
} from '@angular/ssr/node';
import express from 'express';
import { join } from 'node:path';

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
app.set('trust proxy', true);

const angularApp = new AngularNodeAppEngine({
  allowedHosts: [
    'store.dasfusion.ec',
    'dasfusion.ec',
    'www.dasfusion.ec',
    '*.vercel.app',
    'localhost',
    '127.0.0.1'
  ],
  // Vercel envía x-forwarded-host, x-forwarded-proto y x-forwarded-port (443).
  // Sin trustProxyHeaders: true, Angular 21 rechaza x-forwarded-port y hace fallback a CSR vacío.
  trustProxyHeaders: true
});

/**
 * Restaura la ruta real solicitada cuando Vercel reescribe /catalog/:slug -> /api/index?__ssrPath=/catalog/:slug
 */
app.use((req, _res, next) => {
  try {
    const rawUrl = req.originalUrl || req.url || '/';
    const parsed = new URL(rawUrl, 'http://localhost');
    const ssrPath = parsed.searchParams.get('__ssrPath');
    if (ssrPath) {
      parsed.searchParams.delete('__ssrPath');
      const normalizedPath = ssrPath.startsWith('/') ? ssrPath : `/${ssrPath}`;
      const remainingQuery = parsed.searchParams.toString();
      const restoredUrl = remainingQuery ? `${normalizedPath}?${remainingQuery}` : normalizedPath;
      req.url = restoredUrl;
      req.originalUrl = restoredUrl;
    }
  } catch {
    // Continuar con req.url original
  }
  next();
});

/**
 * Servir archivos estáticos desde /browser con caché inmutable para assets compilados
 */
app.use(
  express.static(browserDistFolder, {
    maxAge: '1y',
    index: false,
    redirect: false
  })
);

function isPublicSsrRoute(urlPath: string): boolean {
  const clean = urlPath.split('?')[0] || '/';
  return (
    clean === '/catalog' ||
    clean.startsWith('/catalog/') ||
    clean === '/brands' ||
    clean === '/pc-builder'
  );
}

/**
 * Renderizar todas las demás peticiones mediante Angular SSR, validando que el HTML
 * esté completo antes de permitir caché en CDN/Vercel y devolviendo 503/404 + no-store
 * si hubo error o contenido incompleto.
 */
app.use(async (req, res, next) => {
  try {
    const response = await angularApp.handle(req);
    if (!response) {
      return next();
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text/html')) {
      await writeResponseToNodeResponse(response, res);
      return;
    }

    const html = await response.text();
    const requestPath = req.originalUrl || req.url || '/';
    const hasEmptyAppRoot = /<app-root[^>]*>\s*<\/app-root>/i.test(html);
    const ssrStatusMatch = html.match(/<meta[^>]*name="ssr-status"[^>]*content="(\d{3})"[^>]*>/i);
    const declaredStatus = ssrStatusMatch ? parseInt(ssrStatusMatch[1], 10) : null;

    let finalStatus = response.status;
    let cacheControl = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';

    if (declaredStatus === 503 || (isPublicSsrRoute(requestPath) && hasEmptyAppRoot)) {
      // Nunca cachear una respuesta vacía o cuando Supabase falló temporalmente
      finalStatus = 503;
      cacheControl = 'no-store, no-cache, must-revalidate, max-age=0';
    } else if (declaredStatus === 404) {
      finalStatus = 404;
      cacheControl = 'no-store, no-cache, must-revalidate, max-age=0';
    } else if (!isPublicSsrRoute(requestPath)) {
      cacheControl = 'private, no-store, no-cache, must-revalidate';
    }

    // Copiar cabeceras de Angular respetando status y Cache-Control validados
    response.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === 'cache-control' || lower === 'content-length') return;
      res.setHeader(key, value);
    });

    res.statusCode = finalStatus;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('X-SSR-Rendered', hasEmptyAppRoot ? '0' : '1');
    res.end(html);
  } catch (err) {
    console.error('[SSR] Error inesperado renderizando ruta:', req.originalUrl || req.url, err);
    if (!res.headersSent) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      res.end(
        '<!doctype html><html lang="es-EC"><head><meta charset="utf-8"><title>Servicio temporalmente no disponible | DASFUSION Store</title></head><body><h1>Servicio temporalmente no disponible</h1><p>Por favor intenta nuevamente en unos segundos.</p></body></html>'
      );
    }
  }
});

/**
 * Iniciar el servidor Node cuando se ejecuta directamente (local / Docker / VPS)
 */
if (isMainModule(import.meta.url)) {
  const port = process.env['PORT'] || 4000;
  app.listen(port, (error) => {
    if (error) {
      throw error;
    }
    console.log(`Node Express server (Angular SSR) listening on http://localhost:${port}`);
  });
}

/**
 * Request handler compatible con Angular CLI dev-server y Vercel Serverless Functions
 */
export const reqHandler = createNodeRequestHandler(app);
export default reqHandler;
