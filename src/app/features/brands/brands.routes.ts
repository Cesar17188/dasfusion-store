import { Routes } from '@angular/router';
import { catalogResolver } from '../product-detail/resolvers/product.resolver';

export const BRANDS_ROUTES: Routes = [
  {
    path: '',
    title: 'Marcas Oficiales | DASFUSION Store Ecuador',
    resolve: { catalogReady: catalogResolver },
    loadComponent: () =>
      import('./pages/brands-list/brands-list.component').then((m) => m.BrandsListComponent)
  }
];

