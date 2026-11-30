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

function toIsoDate(dateStr) {
  try {
    const d = dateStr ? new Date(dateStr) : new Date();
    if (!isNaN(d.getTime())) {
      return d.toISOString().split('T')[0];
    }
  } catch {}
  return new Date().toISOString().split('T')[0];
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
  const today = toIsoDate();
  const [products, categories, brands] = await Promise.all([
    fetchTable('products'),
    fetchTable('categories'),
    fetchTable('brands')
  ]);

  const activeProducts = products.filter((p) => p.is_active !== false);
  const activeCategories = categories.filter((c) => c.is_active !== false);
  const activeBrands = brands.filter((b) => b.is_active !== false);

  const urls = [];

  // 1. Main Static Routes
  urls.push({
    loc: `${SITE_URL}/`,
    lastmod: today,
    changefreq: 'daily',
    priority: '1.0'
  });

  urls.push({
    loc: `${SITE_URL}/catalog`,
    lastmod: today,
    changefreq: 'daily',
    priority: '1.0'
  });

  urls.push({
    loc: `${SITE_URL}/pc-builder`,
    lastmod: today,
    changefreq: 'weekly',
    priority: '0.9'
  });

  urls.push({
    loc: `${SITE_URL}/brands`,
    lastmod: today,
    changefreq: 'weekly',
    priority: '0.85'
  });

  urls.push({
    loc: `${SITE_URL}/llms.txt`,
    lastmod: today,
    changefreq: 'monthly',
    priority: '0.6'
  });

  // 2. Dynamic Product Pages (/catalog/:slug)
  const seenSlugs = new Set();
  for (const prod of activeProducts) {
    const slug = toSlug(prod.model, prod.id);
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);

    const images = Array.isArray(prod.images)
      ? prod.images.filter((img) => typeof img === 'string' && /^https?:\/\//i.test(img))
      : [];

    urls.push({
      loc: `${SITE_URL}/catalog/${encodeURIComponent(slug)}`,
      lastmod: toIsoDate(prod.created_at),
      changefreq: 'daily',
      priority: '0.85',
      imageUrl: images[0] || null,
      imageTitle: prod.model ? `${prod.model} | DASFUSION Store Ecuador` : null
    });
  }

  // 3. Category Filter Pages (/catalog?category=...)
  for (const cat of activeCategories) {
    if (!cat.name) continue;
    urls.push({
      loc: `${SITE_URL}/catalog?category=${encodeURIComponent(cat.name)}`,
      lastmod: today,
      changefreq: 'weekly',
      priority: '0.75'
    });
  }

  // 4. Brand Filter Pages (/catalog?brand=...)
  for (const brand of activeBrands) {
    if (!brand.name) continue;
    urls.push({
      loc: `${SITE_URL}/catalog?brand=${encodeURIComponent(brand.name)}`,
      lastmod: today,
      changefreq: 'weekly',
      priority: '0.70'
    });
  }

  const xmlEntries = urls
    .map((u) => {
      let imageBlock = '';
      if (u.imageUrl) {
        imageBlock = `
    <image:image>
      <image:loc>${escapeXml(u.imageUrl)}</image:loc>${
        u.imageTitle
          ? `
      <image:title>${escapeXml(u.imageTitle)}</image:title>`
          : ''
      }
    </image:image>`;
      }

      return `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${u.lastmod}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>${imageBlock}
  </url>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset
  xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"
>
${xmlEntries}
</urlset>
`;

  const outputPath = path.resolve(__dirname, '../public/sitemap.xml');
  fs.writeFileSync(outputPath, xml, 'utf8');
  console.log(
    `[Sitemap] Generado exitosamente en public/sitemap.xml con ${urls.length} URLs (${activeProducts.length} productos, ${activeCategories.length} categorías, ${activeBrands.length} marcas).`
  );
}

generateSitemap();
