import { inject, PendingTasks } from '@angular/core';
import { Meta } from '@angular/platform-browser';
import { ResolveFn } from '@angular/router';
import { Product } from '../../../core/models/product.model';
import { ProductService } from '../../../core/services/product.service';
import { TaxService } from '../../../core/services/tax.service';
import { SeoService } from '../../../core/services/seo.service';

export interface ResolvedProductPayload {
  product: Product | null;
  error: string | null;
}

/**
 * Route Resolver bloqueante SSR + PendingTasks + TransferState para fichas de producto (`catalog/:slug`).
 * Garantiza que Angular SSR (incluso en modo Zoneless y en arranque en frío) NO finalice
 * la serialización del HTML hasta que:
 *   1. Supabase haya respondido con el producto y la tarifa de IVA vigente.
 *   2. Todas las etiquetas SEO (<title>, <meta>, Open Graph, canonical y JSON-LD Product)
 *      estén escritas en el DOM del servidor.
 *   3. Si ocurre un error de conexión con Supabase, marca `ssr-status=503` para que
 *      server.ts devuelva HTTP 503 + Cache-Control: no-store y nunca se cachee HTML incompleto.
 */
export const productResolver: ResolveFn<Product | null> = async (route) => {
  const slug = route.paramMap.get('slug');
  const pendingTasks = inject(PendingTasks);
  const productService = inject(ProductService);
  const taxService = inject(TaxService);
  const seoService = inject(SeoService);
  const meta = inject(Meta);

  if (!slug) {
    meta.updateTag({ name: 'ssr-status', content: '404' });
    return null;
  }

  const done = pendingTasks.add();
  try {
    const [product] = await Promise.all([
      productService.fetchProductBySlugForRoute(slug),
      taxService.syncTaxConfigFromDatabase()
    ]);

    const loadError = productService.lastLoadError();
    if (product) {
      meta.removeTag('name="ssr-status"');
      const basePrice = product.variants?.[0]?.price ?? product.price;
      const finalPriceWithTax = taxService.calculatePriceWithTax(basePrice);
      seoService.setProductSeo(product, finalPriceWithTax);
    } else if (loadError) {
      meta.updateTag({ name: 'ssr-status', content: '503' });
      seoService.updateSeo({
        title: 'Servicio temporalmente no disponible',
        description: 'No se pudo consultar el catálogo en este momento. Intenta nuevamente en unos segundos.',
        url: `/catalog/${slug}`,
        robots: 'noindex, nofollow'
      });
    } else {
      meta.updateTag({ name: 'ssr-status', content: '404' });
      seoService.updateSeo({
        title: 'Producto no disponible',
        description: 'El producto solicitado no se encuentra disponible actualmente en DASFUSION Store.',
        url: `/catalog/${slug}`,
        robots: 'noindex, follow'
      });
    }

    return product;
  } finally {
    done();
  }
};

/**
 * Route Resolver bloqueante SSR + PendingTasks para precargar el catálogo principal (`/catalog`).
 */
export const catalogResolver: ResolveFn<boolean> = async () => {
  const pendingTasks = inject(PendingTasks);
  const productService = inject(ProductService);
  const taxService = inject(TaxService);
  const seoService = inject(SeoService);
  const meta = inject(Meta);

  const done = pendingTasks.add();
  try {
    await Promise.all([
      productService.products().length === 0 ? productService.loadProductsFromDatabase() : Promise.resolve(),
      taxService.syncTaxConfigFromDatabase()
    ]);

    if (productService.lastLoadError() && productService.products().length === 0) {
      meta.updateTag({ name: 'ssr-status', content: '503' });
    } else {
      meta.removeTag('name="ssr-status"');
      seoService.setCatalogSeo(productService.products());
    }

    return true;
  } finally {
    done();
  }
};
