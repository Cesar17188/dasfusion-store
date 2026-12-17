import { inject } from '@angular/core';
import { ResolveFn } from '@angular/router';
import { Product } from '../../../core/models/product.model';
import { ProductService } from '../../../core/services/product.service';
import { TaxService } from '../../../core/services/tax.service';

/**
 * Route Resolver SSR + TransferState para fichas de producto (`catalog/:slug`).
 * Garantiza que Angular SSR espere la respuesta de Supabase antes de serializar el HTML
 * y transfiere el resultado al cliente para evitar una segunda petición en la hidratación.
 */
export const productResolver: ResolveFn<Product | null> = async (route) => {
  const slug = route.paramMap.get('slug');
  if (!slug) {
    return null;
  }

  const productService = inject(ProductService);
  const taxService = inject(TaxService);

  const [product] = await Promise.all([
    productService.fetchProductBySlugForRoute(slug),
    taxService.syncTaxConfigFromDatabase()
  ]);

  return product;
};

/**
 * Route Resolver SSR para precargar el catálogo principal (`/catalog`) antes de emitir HTML.
 */
export const catalogResolver: ResolveFn<boolean> = async () => {
  const productService = inject(ProductService);
  const taxService = inject(TaxService);

  await Promise.all([
    productService.products().length === 0 ? productService.loadProductsFromDatabase() : Promise.resolve(),
    taxService.syncTaxConfigFromDatabase()
  ]);

  return true;
};
