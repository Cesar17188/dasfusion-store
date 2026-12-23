let cachedReqHandler = null;

async function getReqHandler() {
  if (!cachedReqHandler) {
    const serverModule = await import('../dist/DasFusion.Store/server/server.mjs');
    cachedReqHandler = serverModule.reqHandler || serverModule.default;
  }
  return cachedReqHandler;
}

export default async function handler(req, res) {
  try {
    const rawUrl = req.url || '/';
    const parsed = new URL(rawUrl, 'http://localhost');
    const ssrPath = parsed.searchParams.get('__ssrPath');

    if (ssrPath) {
      parsed.searchParams.delete('__ssrPath');
      const normalizedPath = ssrPath.startsWith('/') ? ssrPath : `/${ssrPath}`;
      const remainingQuery = parsed.searchParams.toString();
      const restoredUrl = remainingQuery ? `${normalizedPath}?${remainingQuery}` : normalizedPath;
      req.url = restoredUrl;
      req.originalUrl = restoredUrl;
    } else if (req.headers?.['x-vercel-original-path']) {
      const origPath = String(req.headers['x-vercel-original-path']);
      req.url = origPath;
      req.originalUrl = origPath;
    }
  } catch {
    // Mantener req.url original si falla el parseo
  }

  const reqHandler = await getReqHandler();

  // CRÍTICO en Vercel Serverless: Express retorna undefined de forma síncrona.
  // Debemos esperar explícitamente a que la respuesta HTTP termine ('finish'/'close')
  // para que Vercel no cierre/congele la función antes de que Supabase y SSR completen el HTML.
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      res.removeListener('finish', onDone);
      res.removeListener('close', onDone);
      res.removeListener('error', onErr);
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    const onErr = (err) => {
      cleanup();
      reject(err);
    };

    res.once('finish', onDone);
    res.once('close', onDone);
    res.once('error', onErr);

    try {
      reqHandler(req, res);
    } catch (err) {
      onErr(err);
    }
  });
}
