const SITE_URL = 'https://store.dasfusion.ec';
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://tlcfraajvqvgaqicehjb.supabase.co';
const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRsY2ZyYWFqdnF2Z2FxaWNlaGpiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkxNjM2NzYsImV4cCI6MjEwNDczOTY3Nn0.mFMHXS5e6H0eLaOLPEciRU304zuSrkfIL6_Oeabhoag';

function escapeXml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toSlug(model, fallbackId) {
  const modelName = String(model || 'Producto').trim();
  return (
    modelName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallbackId
  );
}

function safeLastMod(dateStr) {
  if (!dateStr) return null;
  try {
    const parsed = new Date(dateStr);
    const now = new Date();
    if (isNaN(parsed.getTime())) return null;
    // Evitar fechas futuras que Google Search Console rechaza
    const safeDate = parsed.getTime() > now.getTime() ? now : parsed;
    return safeDate.toISOString().split('T')[0];
  } catch {
    return null;
  }
}

async function fetchSupabase(endpoint) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${endpoint}`, {
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`
      }
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

module.exports = async function handler(req, res) {
  try {
    const [products, variants] = await Promise.all([
      fetchSupabase('products?select=id,model,is_active,created_at&order=created_at.desc'),
      fetchSupabase('product_variants?select=product_id,stock,attributes')
    ]);

    // Calcular stock total disponible (físico + virtual) por producto
    const stockByProduct = new Map();
    for (const v of variants) {
      if (!v || !v.product_id) continue;
      const phys =
        v.attributes && v.attributes.stock_physical !== undefined
          ? Number(v.attributes.stock_physical) || 0
          : Number(v.stock) || 0;
      const virt =
        v.attributes && v.attributes.stock_virtual !== undefined
          ? Number(v.attributes.stock_virtual) || 0
          : 0;
      const total = phys + virt;
      stockByProduct.set(v.product_id, (stockByProduct.get(v.product_id) || 0) + total);
    }

    const today = new Date().toISOString().split('T')[0];

    const urls = [
      { loc: `${SITE_URL}/`, lastmod: today, changefreq: 'daily', priority: '1.0' },
      { loc: `${SITE_URL}/catalog`, lastmod: today, changefreq: 'daily', priority: '1.0' },
      { loc: `${SITE_URL}/pc-builder`, lastmod: today, changefreq: 'weekly', priority: '0.9' },
      { loc: `${SITE_URL}/brands`, lastmod: today, changefreq: 'weekly', priority: '0.8' }
    ];

    // Incluir dinámicamente solo productos activos con stock disponible (> 0)
    const seenSlugs = new Set();
    for (const prod of products) {
      if (!prod || prod.is_active === false) continue;
      const totalStock = stockByProduct.get(prod.id) || 0;
      if (totalStock <= 0) continue;

      const slug = toSlug(prod.model, prod.id);
      if (!slug || seenSlugs.has(slug)) continue;
      seenSlugs.add(slug);

      urls.push({
        loc: `${SITE_URL}/catalog/${encodeURIComponent(slug)}`,
        lastmod: safeLastMod(prod.created_at),
        changefreq: 'daily',
        priority: '0.9'
      });
    }

    const xmlEntries = urls
      .map((u) => {
        const lastModTag = u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : '';
        return `  <url>
    <loc>${escapeXml(u.loc)}</loc>${lastModTag}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`;
      })
      .join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${xmlEntries}
</urlset>
`;

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    // Caché en el Edge de Vercel por 5 minutos (refleja ingresos/salidas de stock casi al instante sin redeploy)
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    res.end(xml);
  } catch (err) {
    // Fallback mínimo válido para no romper Google Search Console ante cortes momentáneos
    const fallbackXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${SITE_URL}/</loc>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${SITE_URL}/catalog</loc>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${SITE_URL}/pc-builder</loc>
    <changefreq>weekly</changefreq>
    <priority>0.9</priority>
  </url>
  <url>
    <loc>${SITE_URL}/brands</loc>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
</urlset>
`;
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=60');
    res.end(fallbackXml);
  }
};
