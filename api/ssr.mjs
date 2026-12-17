export default async function handler(req, res) {
  const { reqHandler } = await import('../dist/DasFusion.Store/server/server.mjs');
  return reqHandler(req, res);
}
