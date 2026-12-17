import { Routes } from '@angular/router';
import { catalogResolver, productResolver } from '../product-detail/resolvers/product.resolver';

export const CATALOG_ROUTES: Routes = [
  {
    path: '',
    title: 'Catálogo Oficial | DASFUSION Store Ecuador',
    resolve: { catalogReady: catalogResolver },
    loadComponent: () => import('./pages/catalog-list/catalog-list.component').then((m) => m.CatalogListComponent)
  },
  {
    path: ':slug',
    resolve: { product: productResolver },
    loadComponent: () => import('../product-detail/pages/product-detail/product-detail.component').then((m) => m.ProductDetailComponent)
  }
];
