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

/**
 * Renderizar todas las demás peticiones mediante Angular SSR
 */
app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) => (response ? writeResponseToNodeResponse(response, res) : next()))
    .catch(next);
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
