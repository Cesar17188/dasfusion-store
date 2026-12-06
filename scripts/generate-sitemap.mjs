import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SITE_URL = 'https://store.dasfusion.ec';
const SUPABASE_URL = 'https://tlcfraajvqvgaqicehjb.supabase.co';
const SUPABASE_ANON_KEY =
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

async function fetchTable(table) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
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

async function generateSitemap() {
  const products = await fetchTable('products');
  const activeProducts = products.filter((p) => p.is_active !== false);

  const urls = [
    { loc: `${SITE_URL}/`, changefreq: 'daily', priority: '1.0' },
    { loc: `${SITE_URL}/catalog`, changefreq: 'daily', priority: '1.0' },
    { loc: `${SITE_URL}/pc-builder`, changefreq: 'weekly', priority: '0.9' },
    { loc: `${SITE_URL}/brands`, changefreq: 'weekly', priority: '0.8' }
  ];

  const seenSlugs = new Set();
  for (const prod of activeProducts) {
    const slug = toSlug(prod.model, prod.id);
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);

    urls.push({
      loc: `${SITE_URL}/catalog/${encodeURIComponent(slug)}`,
      changefreq: 'weekly',
      priority: '0.8'
    });
  }

  const xmlEntries = urls
    .map(
      (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`
    )
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${xmlEntries}
</urlset>
`;

  const sitemapPath = path.resolve(__dirname, '../public/sitemap.xml');
  const sitemapMainPath = path.resolve(__dirname, '../public/sitemap-main.xml');
  fs.writeFileSync(sitemapPath, xml, 'utf8');
  fs.writeFileSync(sitemapMainPath, xml, 'utf8');
  console.log(
    `[Sitemap] Generado exitosamente en public/sitemap.xml y public/sitemap-main.xml con ${urls.length} URLs canónicas.`
  );
}

generateSitemap();
