import { RenderMode, ServerRoute } from '@angular/ssr';

export const serverRoutes: ServerRoute[] = [
  // Ruta raíz pre-renderizada en build
  {
    path: '',
    renderMode: RenderMode.Prerender
  },
  // Catálogo principal y marcas renderizados dinámicamente en servidor con datos en vivo de Supabase
  {
    path: 'catalog',
    renderMode: RenderMode.Server
  },
  // Fichas dinámicas de producto renderizadas en tiempo real en el servidor para SEO completo
  {
    path: 'catalog/:slug',
    renderMode: RenderMode.Server
  },
  {
    path: 'brands',
    renderMode: RenderMode.Server
  },
  {
    path: 'pc-builder',
    renderMode: RenderMode.Server
  },
  // Rutas privadas, de administración, autenticación y checkout (solo cliente)
  {
    path: 'admin/**',
    renderMode: RenderMode.Client
  },
  {
    path: 'admin',
    renderMode: RenderMode.Client
  },
  {
    path: 'checkout/**',
    renderMode: RenderMode.Client
  },
  {
    path: 'orders/**',
    renderMode: RenderMode.Client
  },
  {
    path: 'orders',
    renderMode: RenderMode.Client
  },
  {
    path: 'account/**',
    renderMode: RenderMode.Client
  },
  {
    path: 'account',
    renderMode: RenderMode.Client
  },
  {
    path: 'auth/**',
    renderMode: RenderMode.Client
  },
  // Fallback general en servidor
  {
    path: '**',
    renderMode: RenderMode.Server
  }
];
