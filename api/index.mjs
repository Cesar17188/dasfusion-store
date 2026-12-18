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

  const { reqHandler } = await import('../dist/DasFusion.Store/server/server.mjs');
  return reqHandler(req, res);
}
