import { Injectable, signal, computed, inject, PLATFORM_ID, TransferState, makeStateKey } from '@angular/core';
import { isPlatformBrowser, isPlatformServer } from '@angular/common';
import { Product, ProductFilter } from '../models/product.model';
import { SupabaseService } from './supabase.service';
import { DbProduct, DbCategory, DbBrand } from '../models/supabase.model';
import { TaxService } from './tax.service';
import { RealtimeSyncService } from './realtime-sync.service';

const NEW_PROMO_STORAGE_KEY = 'das_new_products_promo_ids_v1';
const NEW_PROMO_CUSTOMIZED_KEY = 'das_new_products_promo_customized_v1';
const CATALOG_PRODUCTS_STATE_KEY = makeStateKey<Product[]>('dasfusion_catalog_products');
const CATALOG_CATEGORIES_STATE_KEY = makeStateKey<DbCategory[]>('dasfusion_catalog_categories');
const CATALOG_BRANDS_STATE_KEY = makeStateKey<DbBrand[]>('dasfusion_catalog_brands');

export interface SearchBrandResult {
  id: string;
  name: string;
  slug: string;
  productCount: number;
  categories: string[];
  initials: string;
  score: number;
}

export interface SearchCategoryResult {
  name: string;
  productCount: number;
  score: number;
}

export interface CatalogSearchResults {
  brands: SearchBrandResult[];
  categories: SearchCategoryResult[];
  products: Product[];
  totalProducts: number;
}

interface IndexedProduct {
  product: Product;
  nameNorm: string;
  compactName: string;
  brandNorm: string;
  categoryNorm: string;
  skusNorm: string;
  skusCompact: string;
  variantNamesNorm: string;
  tagsNorm: string;
  specsNorm: string;
  descNorm: string;
  allWords: string[];
}

interface IndexedBrand {
  id: string;
  name: string;
  slug: string;
  nameNorm: string;
  compactName: string;
  categories: string[];
  categoriesNorm: string;
  productCount: number;
  initials: string;
}

function normalizeSearchText(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompactText(value: string): string {
  return normalizeSearchText(value).replace(/[^a-z0-9]/g, '');
}

/**
 * Verifica si dos palabras difieren en como máximo 1 edición (inserción, eliminación,
 * sustitución o transposición adyacente) para tolerar errores de tipeo en búsquedas.
 */
function isWithinOneEdit(a: string, b: string): boolean {
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > 1) return false;
  if (a === b) return true;

  if (lenA === lenB) {
    let diffs = 0;
    for (let i = 0; i < lenA; i++) {
      if (a[i] !== b[i]) {
        // Transposición adyacente (ej: "ryzne" vs "ryzen")
        if (i + 1 < lenA && a[i] === b[i + 1] && a[i + 1] === b[i]) {
          diffs++;
          i++;
        } else {
          diffs++;
        }
        if (diffs > 1) return false;
      }
    }
    return diffs === 1;
  }

  const shorter = lenA < lenB ? a : b;
  const longer = lenA < lenB ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++;
      j++;
    } else {
      if (skipped) return false;
      skipped = true;
      j++;
    }
  }
  return true;
}

@Injectable({
  providedIn: 'root'
})
export class ProductService {
  private readonly supabaseService = inject(SupabaseService);
  private readonly taxService = inject(TaxService);
  private readonly realtimeSync = inject(RealtimeSyncService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly transferState = inject(TransferState);
  private readonly isBrowser = isPlatformBrowser(this.platformId);
  private readonly isServer = isPlatformServer(this.platformId);
  private readonly productsSignal = signal<Product[]>([]);
  private readonly categoriesSignal = signal<string[]>([]);
  private readonly brandsSignal = signal<string[]>([]);
  private readonly rawCategoriesSignal = signal<DbCategory[]>([]);
  private readonly rawBrandsSignal = signal<DbBrand[]>([]);
  readonly dbCategories = this.rawCategoriesSignal.asReadonly();
  readonly dbBrands = this.rawBrandsSignal.asReadonly();
  readonly isLoading = signal<boolean>(true);
  readonly lastLoadError = signal<string | null>(null);
  private isRefreshing = false;
  private pendingLoadPromise: Promise<void> | null = null;

  /**
   * IDs of products selected by the administrator to appear in the
   * "Franja de Productos Nuevos" below the promotional banner carousel.
   */
  readonly newPromoProductIds = signal<string[]>(this.loadNewPromoIdsFromStorage());

  // Store only displays products where isActive !== false, with isNew synced to newPromoProductIds
  readonly products = computed<Product[]>(() => {
    const newIds = new Set(this.newPromoProductIds());
    return this.productsSignal()
      .filter((p) => p.isActive !== false)
      .map((p): Product => ({
        ...p,
        isNew: newIds.has(p.id)
      }));
  });

  /**
   * Ordered list of active products selected for the "Productos Nuevos" strip
   */
  readonly newPromoProducts = computed<Product[]>(() => {
    const activeMap = new Map<string, Product>(this.products().map((p) => [p.id, p]));
    const result: Product[] = [];
    for (const id of this.newPromoProductIds()) {
      const found = activeMap.get(id);
      if (found) {
        result.push(found);
      }
    }
    return result;
  });

  readonly categories = computed(() => {
    const fromProducts = this.products().map((p) => p.category);
    const fromDb = this.categoriesSignal();
    return Array.from(new Set([...fromDb, ...fromProducts])).filter(Boolean);
  });

  readonly brands = computed(() => {
    const fromProducts = this.products().map((p) => p.brand);
    const fromDb = this.brandsSignal();
    return Array.from(new Set([...fromDb, ...fromProducts])).filter(Boolean).sort();
  });

  /**
   * Índice precomputado de productos activos para búsquedas instantáneas por nombre,
   * marca, categoría, SKU, variantes, etiquetas y ficha técnica.
   */
  private readonly indexedProducts = computed<IndexedProduct[]>(() => {
    return this.products().map((product) => {
      const nameNorm = normalizeSearchText(product.name);
      const compactName = normalizeCompactText(product.name);
      const brandNorm = normalizeSearchText(product.brand);
      const categoryNorm = normalizeSearchText(
        `${product.category || ''} ${product.subCategory || ''}`
      );
      const skus = (product.variants || []).map((v) => v.sku || '').filter(Boolean);
      const skusNorm = normalizeSearchText(skus.join(' '));
      const skusCompact = normalizeCompactText(skus.join(' '));
      const variantNamesNorm = normalizeSearchText(
        (product.variants || []).map((v) => v.name || '').join(' ')
      );
      const tagsNorm = normalizeSearchText((product.tags || []).join(' '));
      const specsText = (product.specifications || [])
        .flatMap((g) => [
          g.category || '',
          ...Object.entries(g.specs || {}).flatMap(([k, v]) => [k, String(v ?? '')])
        ])
        .join(' ');
      const specsNorm = normalizeSearchText(specsText);
      const descNorm = normalizeSearchText(
        `${product.shortDescription || ''} ${product.description || ''}`
      );
      const allWords = Array.from(
        new Set(
          `${nameNorm} ${brandNorm} ${categoryNorm} ${skusNorm} ${variantNamesNorm} ${tagsNorm}`
            .split(/[^a-z0-9]+/)
            .filter((w) => w.length >= 3)
        )
      );

      return {
        product,
        nameNorm,
        compactName,
        brandNorm,
        categoryNorm,
        skusNorm,
        skusCompact,
        variantNamesNorm,
        tagsNorm,
        specsNorm,
        descNorm,
        allWords
      };
    });
  });

  /**
   * Índice precomputado de marcas registradas en la BD y presentes en productos activos,
   * con conteo de productos y categorías asociadas.
   */
  private readonly indexedBrands = computed<IndexedBrand[]>(() => {
    const dbBrands = this.rawBrandsSignal();
    const dbCategories = this.rawCategoriesSignal();
    const products = this.products();

    const map = new Map<
      string,
      { id: string; name: string; slug: string; categoryNames: Set<string>; productCount: number }
    >();

    for (const b of dbBrands) {
      const cleanName = (b.name || '').trim();
      const key = normalizeSearchText(cleanName);
      if (!key) continue;

      const catIds =
        Array.isArray(b.category_ids) && b.category_ids.length > 0
          ? b.category_ids
          : b.category_id
            ? [b.category_id]
            : [];
      const catNames = new Set<string>();
      for (const cid of catIds) {
        const found = dbCategories.find((c) => c.id === cid);
        if (found?.name) catNames.add(found.name);
      }

      map.set(key, {
        id: b.id,
        name: cleanName,
        slug: b.slug || key.replace(/[^a-z0-9]+/g, '-'),
        categoryNames: catNames,
        productCount: 0
      });
    }

    for (const p of products) {
      const cleanBrand = (p.brand || '').trim();
      const key = normalizeSearchText(cleanBrand);
      if (!key || key === 'generico') continue;

      const existing = map.get(key);
      if (existing) {
        existing.productCount += 1;
        if (p.category) existing.categoryNames.add(p.category);
      } else {
        const catNames = new Set<string>();
        if (p.category) catNames.add(p.category);
        map.set(key, {
          id: `prod-brand-${key}`,
          name: cleanBrand,
          slug: key.replace(/[^a-z0-9]+/g, '-'),
          categoryNames: catNames,
          productCount: 1
        });
      }
    }

    const result: IndexedBrand[] = [];
    map.forEach((entry) => {
      const words = entry.name.split(/\s+/).filter(Boolean);
      const initials =
        words.length >= 2
          ? (words[0][0] + words[1][0]).toUpperCase()
          : entry.name.slice(0, 2).toUpperCase();
      const categories = Array.from(entry.categoryNames).sort((a, b) => a.localeCompare(b, 'es'));

      result.push({
        id: entry.id,
        name: entry.name,
        slug: entry.slug,
        nameNorm: normalizeSearchText(entry.name),
        compactName: normalizeCompactText(entry.name),
        categories,
        categoriesNorm: normalizeSearchText(categories.join(' ')),
        productCount: entry.productCount,
        initials
      });
    });

    return result.sort(
      (a, b) => b.productCount - a.productCount || a.name.localeCompare(b.name, 'es')
    );
  });

  constructor() {
    if (this.isBrowser && this.transferState.hasKey(CATALOG_PRODUCTS_STATE_KEY)) {
      const hydratedProducts = this.transferState.get(CATALOG_PRODUCTS_STATE_KEY, []);
      this.transferState.remove(CATALOG_PRODUCTS_STATE_KEY);

      if (this.transferState.hasKey(CATALOG_CATEGORIES_STATE_KEY)) {
        const cats = this.transferState.get(CATALOG_CATEGORIES_STATE_KEY, []);
        this.transferState.remove(CATALOG_CATEGORIES_STATE_KEY);
        this.rawCategoriesSignal.set(cats);
        this.categoriesSignal.set(cats.map((c) => c.name));
      }
      if (this.transferState.hasKey(CATALOG_BRANDS_STATE_KEY)) {
        const brs = this.transferState.get(CATALOG_BRANDS_STATE_KEY, []);
        this.transferState.remove(CATALOG_BRANDS_STATE_KEY);
        this.rawBrandsSignal.set(brs);
        this.brandsSignal.set(brs.map((b) => b.name));
      }

      this.productsSignal.set(hydratedProducts);
      this.isLoading.set(false);
    } else if (this.isBrowser) {
      this.loadProductsFromDatabase();
    }

    this.realtimeSync.register('catalog', () => this.loadProductsFromDatabase(true));
  }

  /**
   * Consulta un producto por slug/ID con soporte de TransferState para SSR.
   * En el servidor consulta Supabase y serializa el resultado en TransferState;
   * en el cliente reutiliza los datos transferidos durante la hidratación sin duplicar peticiones.
   */
  async fetchProductBySlugForRoute(slug: string): Promise<Product | null> {
    const productKey = makeStateKey<Product | null>(`dasfusion_product_${slug}`);

    if (this.isBrowser && this.transferState.hasKey(productKey)) {
      const transferred = this.transferState.get(productKey, null);
      this.transferState.remove(productKey);
      if (transferred && !this.getProductById(transferred.id)) {
        this.productsSignal.update((prev) => [transferred, ...prev]);
      }
      return transferred;
    }

    // Si ya tenemos el catálogo cargado en memoria, evitar petición extra
    const existing = this.getProductBySlug(slug) || this.getProductById(slug);
    if (existing) {
      if (this.isServer) {
        this.transferState.set(productKey, existing);
      }
      return existing;
    }

    // Cargar catálogo desde Supabase (reutilizando petición en vuelo si existe)
    await this.loadProductsFromDatabase();

    const found = this.getProductBySlug(slug) || this.getProductById(slug) || null;
    if (this.isServer) {
      this.transferState.set(productKey, found);
    }
    return found;
  }

  async loadProductsFromDatabase(silent = false): Promise<void> {
    if (this.pendingLoadPromise) {
      return this.pendingLoadPromise;
    }
    if (this.isRefreshing && silent) return;

    this.pendingLoadPromise = this.executeLoadProductsFromDatabase(silent).finally(() => {
      this.pendingLoadPromise = null;
    });
    return this.pendingLoadPromise;
  }

  private async executeLoadProductsFromDatabase(silent = false): Promise<void> {
    this.isRefreshing = true;
    this.lastLoadError.set(null);
    if (!silent) {
      this.isLoading.set(true);
    }

    const maxAttempts = this.isServer ? 3 : 2;
    let lastErrorMessage: string | null = null;

    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          let [prodRes, varRes, catRes, brandRes] = await Promise.all([
            (this.supabaseService.publicFrom('products') as any).select('*').order('created_at', { ascending: false }),
            (this.supabaseService.publicFrom('product_variants') as any).select('*'),
            (this.supabaseService.publicFrom('categories') as any).select('*').order('name'),
            (this.supabaseService.publicFrom('brands') as any).select('*').order('name')
          ]);

          // Si en navegador alguna política RLS específica requiere cliente autenticado, reintentar
          if ((prodRes.error || !prodRes.data) && this.isBrowser) {
            [prodRes, varRes, catRes, brandRes] = await Promise.all([
              (this.supabaseService.from('products') as any).select('*').order('created_at', { ascending: false }),
              (this.supabaseService.from('product_variants') as any).select('*'),
              (this.supabaseService.from('categories') as any).select('*').order('name'),
              (this.supabaseService.from('brands') as any).select('*').order('name')
            ]);
          }

          if (prodRes.error || !Array.isArray(prodRes.data)) {
            lastErrorMessage = prodRes.error?.message || 'Respuesta inválida de Supabase al cargar productos';
            if (attempt < maxAttempts) {
              await new Promise((r) => setTimeout(r, 300 * attempt));
              continue;
            }
            this.lastLoadError.set(lastErrorMessage);
            if (!silent) {
              this.productsSignal.set([]);
            }
            return;
          }

          const catData = (catRes.data || []) as any[];
          const brandData = (brandRes.data || []) as any[];
          const prodData = (prodRes.data || []) as DbProduct[];
          const varData = (varRes.data || []) as any[];

          // Keep full relational category and brand data
          this.rawCategoriesSignal.set(catData.filter((c) => c.is_active !== false));
          this.rawBrandsSignal.set(
            brandData.filter((b) => b.is_active !== false).map((b) => ({
              ...b,
              category_ids: b.category_ids || (b.category_id ? [b.category_id] : [])
            }))
          );

          // Populate DB categories and brands
          this.categoriesSignal.set(
            catData.filter((c) => c.is_active !== false).map((c) => c.name)
          );
          this.brandsSignal.set(
            brandData.filter((b) => b.is_active !== false).map((b) => b.name)
          );

          const mapped: Product[] = prodData.map((dbP) => {
            const cat = catData.find((c) => c.id === dbP.category_id);
            const brand = brandData.find((b) => b.id === dbP.brand_id);
            const vars = varData
              .filter((v) => v.product_id === dbP.id)
              .map((v) => {
                const stockPhys = v.attributes?.['stock_physical'] !== undefined
                  ? Number(v.attributes['stock_physical'])
                  : (Number(v.stock) || 0);
                const stockVirt = v.attributes?.['stock_virtual'] !== undefined
                  ? Number(v.attributes['stock_virtual'])
                  : 0;
                const totalStock = stockPhys + stockVirt;

                const compareAtRaw = v.attributes?.['compare_at_price'] !== undefined
                  ? (v.attributes['compare_at_price'] !== null ? Number(v.attributes['compare_at_price']) : undefined)
                  : (v.compare_at_price !== undefined && v.compare_at_price !== null ? Number(v.compare_at_price) : undefined);

                const rawDiscountPct = v.attributes?.['discount_percent'] !== undefined
                  ? (v.attributes['discount_percent'] !== null ? Number(v.attributes['discount_percent']) : undefined)
                  : (v.discount_percent !== undefined && v.discount_percent !== null ? Number(v.discount_percent) : undefined);

                // Discount is valid only if greater than 0% and compareAtPrice > price
                const hasOffer = (rawDiscountPct !== undefined ? rawDiscountPct > 0 : true) &&
                                 (compareAtRaw !== undefined && compareAtRaw > Number(v.price));

                const compareAt = hasOffer ? compareAtRaw : undefined;
                const discountPct = (rawDiscountPct !== undefined && rawDiscountPct > 0)
                  ? rawDiscountPct
                  : (compareAt && compareAt > Number(v.price) ? Math.round(((compareAt - Number(v.price)) / compareAt) * 100) : undefined);

                return {
                  id: v.id,
                  name: v.variant_name,
                  sku: v.sku,
                  price: Number(v.price) || 0,
                  compareAtPrice: compareAt,
                  discountPercentage: (discountPct !== undefined && discountPct > 0) ? discountPct : undefined,
                  stock: totalStock,
                  stock_physical: stockPhys,
                  stock_virtual: stockVirt,
                  attributes: v.attributes || {}
                };
              });

            const minPrice = vars.length > 0 ? Math.min(...vars.map((v) => v.price)) : 0;
            const minVar = vars.find((v) => v.price === minPrice);
            const prodCompareAt = (minVar?.compareAtPrice && minVar.compareAtPrice > minPrice)
              ? minVar.compareAtPrice
              : undefined;
            const prodDiscount = (minVar?.discountPercentage && minVar.discountPercentage > 0)
              ? minVar.discountPercentage
              : (prodCompareAt && prodCompareAt > minPrice ? Math.round(((prodCompareAt - minPrice) / prodCompareAt) * 100) : undefined);
            const totalStock = vars.reduce((acc: number, v) => acc + v.stock, 0);
            const totalPhys = vars.reduce((acc: number, v) => acc + (v.stock_physical || 0), 0);
            const totalVirt = vars.reduce((acc: number, v) => acc + (v.stock_virtual || 0), 0);

            const modelName = (dbP.model || 'Producto').trim();
            return {
              id: dbP.id,
              name: modelName,
              slug: modelName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || dbP.id,
              brand: brand?.name || 'Genérico',
              category: cat?.name || 'General',
              subCategory: cat?.parent_id ? cat.name : undefined,
              description: dbP.long_description || dbP.short_description || '',
              shortDescription: dbP.short_description || '',
              price: minPrice,
              compareAtPrice: prodCompareAt,
              discountPercentage: prodDiscount,
              images: Array.isArray(dbP.images) && dbP.images.length > 0 ? dbP.images : ['https://images.unsplash.com/photo-1591799264318-7e6ef8ddb7ea?auto=format&fit=crop&w=600&q=80'],
              stock: totalStock,
              stock_physical: totalPhys,
              stock_virtual: totalVirt,
              rating: 5.0,
              reviewCount: 0,
              isFeatured: true,
              isNew: true,
              specifications: Array.isArray(dbP.specifications) ? dbP.specifications : [],
              variants: vars,
              tags: [cat?.name, brand?.name, dbP.model].filter(Boolean) as string[],
              isActive: dbP.is_active !== false
            };
          });

          // Set strictly the database products, without hardcoded mocks
          this.productsSignal.set(mapped);
          this.lastLoadError.set(null);

          // Guardar en TransferState durante SSR para evitar segunda petición duplicada en el cliente
          if (this.isServer) {
            this.transferState.set(CATALOG_PRODUCTS_STATE_KEY, mapped);
            this.transferState.set(CATALOG_CATEGORIES_STATE_KEY, this.rawCategoriesSignal());
            this.transferState.set(CATALOG_BRANDS_STATE_KEY, this.rawBrandsSignal());
          }

          // Synchronize "Productos Nuevos" selection from DB variant attributes or localStorage
          const dbExplicitFlags = varData.some(
            (v) => v.attributes?.['is_new_promo'] === true || v.attributes?.['is_new_promo'] === false
          );

          if (dbExplicitFlags) {
            const selectedEntries: Array<{ productId: string; order: number }> = [];
            const seenProdIds = new Set<string>();
            for (const v of varData) {
              if (v.attributes?.['is_new_promo'] === true && v.product_id && !seenProdIds.has(v.product_id)) {
                seenProdIds.add(v.product_id);
                selectedEntries.push({
                  productId: v.product_id,
                  order: typeof v.attributes?.['new_promo_order'] === 'number' ? v.attributes['new_promo_order'] : 9999
                });
              }
            }
            selectedEntries.sort((a, b) => a.order - b.order);
            const dbIds = selectedEntries.map((e) => e.productId);
            this.newPromoProductIds.set(dbIds);
            this.saveNewPromoIdsToStorage(dbIds, true);
          } else if (!this.hasCustomNewPromoInStorage()) {
            const defaultIds = mapped
              .filter((p) => p.isActive !== false)
              .slice(0, 4)
              .map((p) => p.id);
            this.newPromoProductIds.set(defaultIds);
            this.saveNewPromoIdsToStorage(defaultIds, false);
          } else {
            const validIds = new Set(mapped.map((p) => p.id));
            const cleaned = this.newPromoProductIds().filter((id) => validIds.has(id));
            this.newPromoProductIds.set(cleaned);
          }
          return;
        } catch (err: any) {
          lastErrorMessage = err?.message || 'Error de conexión con Supabase';
          console.error(`Error al cargar productos desde Supabase (intento ${attempt}/${maxAttempts}):`, err);
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 300 * attempt));
            continue;
          }
          this.lastLoadError.set(lastErrorMessage);
          if (!silent) {
            this.productsSignal.set([]);
          }
        }
      }
    } finally {
      this.isRefreshing = false;
      if (!silent) {
        this.isLoading.set(false);
      }
    }
  }

  private loadNewPromoIdsFromStorage(): string[] {
    if (!this.isBrowser) return [];
    try {
      const raw = localStorage.getItem(NEW_PROMO_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((id) => typeof id === 'string');
        }
      }
    } catch {}
    return [];
  }

  private hasCustomNewPromoInStorage(): boolean {
    if (!this.isBrowser) return false;
    try {
      return localStorage.getItem(NEW_PROMO_CUSTOMIZED_KEY) === 'true';
    } catch {
      return false;
    }
  }

  private saveNewPromoIdsToStorage(ids: string[], customized = true): void {
    if (!this.isBrowser) return;
    try {
      localStorage.setItem(NEW_PROMO_STORAGE_KEY, JSON.stringify(ids));
      localStorage.setItem(NEW_PROMO_CUSTOMIZED_KEY, customized ? 'true' : 'false');
    } catch {}
  }

  isProductInNewStrip(productId: string): boolean {
    return this.newPromoProductIds().includes(productId);
  }

  async toggleProductInNewStrip(productId: string, forceState?: boolean): Promise<boolean> {
    const current = this.newPromoProductIds();
    const exists = current.includes(productId);
    const shouldInclude = forceState !== undefined ? forceState : !exists;

    let updated: string[];
    if (shouldInclude && !exists) {
      updated = [...current, productId];
    } else if (!shouldInclude && exists) {
      updated = current.filter((id) => id !== productId);
    } else {
      updated = [...current];
    }

    this.newPromoProductIds.set(updated);
    this.saveNewPromoIdsToStorage(updated, true);
    await this.persistProductNewPromoFlagInDb(productId, shouldInclude, updated.indexOf(productId) + 1);
    this.realtimeSync.notifyLocalChange('catalog');
    return shouldInclude;
  }

  async moveProductInNewStrip(productId: string, direction: 'left' | 'right'): Promise<void> {
    const current = [...this.newPromoProductIds()];
    const idx = current.indexOf(productId);
    if (idx === -1) return;
    const targetIdx = direction === 'left' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= current.length) return;

    const [removed] = current.splice(idx, 1);
    current.splice(targetIdx, 0, removed);

    this.newPromoProductIds.set(current);
    this.saveNewPromoIdsToStorage(current, true);

    await Promise.allSettled(
      current.map((id, i) => this.persistProductNewPromoFlagInDb(id, true, i + 1))
    );
    this.realtimeSync.notifyLocalChange('catalog');
  }

  async clearNewStripProducts(): Promise<void> {
    const previous = [...this.newPromoProductIds()];
    this.newPromoProductIds.set([]);
    this.saveNewPromoIdsToStorage([], true);
    await Promise.allSettled(
      previous.map((id) => this.persistProductNewPromoFlagInDb(id, false, null))
    );
    this.realtimeSync.notifyLocalChange('catalog');
  }

  async restoreDefaultNewStripProducts(count = 4): Promise<void> {
    const previous = [...this.newPromoProductIds()];
    const defaultIds = this.productsSignal()
      .filter((p) => p.isActive !== false)
      .slice(0, count)
      .map((p) => p.id);

    this.newPromoProductIds.set(defaultIds);
    this.saveNewPromoIdsToStorage(defaultIds, true);

    const toDisable = previous.filter((id) => !defaultIds.includes(id));
    await Promise.allSettled([
      ...toDisable.map((id) => this.persistProductNewPromoFlagInDb(id, false, null)),
      ...defaultIds.map((id, idx) => this.persistProductNewPromoFlagInDb(id, true, idx + 1))
    ]);
    this.realtimeSync.notifyLocalChange('catalog');
  }

  private async persistProductNewPromoFlagInDb(
    productId: string,
    isNewPromo: boolean,
    order: number | null
  ): Promise<void> {
    const prod = this.productsSignal().find((p) => p.id === productId);
    const variants = prod?.variants || [];

    // Update in-memory variant attributes as well
    this.productsSignal.update((list) =>
      list.map((p) => {
        if (p.id !== productId) return p;
        return {
          ...p,
          isNew: isNewPromo,
          variants: (p.variants || []).map((v) => ({
            ...v,
            attributes: {
              ...(v.attributes || {}),
              is_new_promo: isNewPromo,
              new_promo_order: order
            }
          }))
        };
      })
    );

    try {
      for (const v of variants) {
        const nextAttrs = {
          ...(v.attributes || {}),
          is_new_promo: isNewPromo,
          new_promo_order: order
        };
        await (this.supabaseService.from('product_variants') as any)
          .update({ attributes: nextAttrs })
          .eq('id', v.id);
      }
    } catch {}
  }

  /**
   * Instantly toggles the product visibility in the storefront signal
   */
  setProductActive(productId: string, isActive: boolean): void {
    this.productsSignal.update((list) =>
      list.map((p) => {
        if (p.id === productId) {
          return { ...p, isActive };
        }
        return p;
      })
    );
  }

  /**
   * Instantly removes deleted products from the storefront signal and new-products strip
   */
  removeProducts(productIds: string[]): void {
    if (!productIds || productIds.length === 0) return;
    const idSet = new Set(productIds);
    this.productsSignal.update((list) => list.filter((p) => !idSet.has(p.id)));
    const remainingNewIds = this.newPromoProductIds().filter((id) => !idSet.has(id));
    if (remainingNewIds.length !== this.newPromoProductIds().length) {
      this.newPromoProductIds.set(remainingNewIds);
      this.saveNewPromoIdsToStorage(remainingNewIds, true);
    }
  }

  /**
   * Instantly updates a variant's stock and recalculates its parent product's total stock in the storefront signal
   */
  updateVariantStockInStore(variantId: string, stockPhysical: number, stockVirtual = 0): void {
    const phys = Math.max(0, Number(stockPhysical) || 0);
    const virt = Math.max(0, Number(stockVirtual) || 0);
    const totalVarStock = phys + virt;

    this.productsSignal.update((list) =>
      list.map((p) => {
        if (!p.variants || !p.variants.some((v) => v.id === variantId)) {
          return p;
        }
        const updatedVariants = p.variants.map((v) =>
          v.id === variantId
            ? {
                ...v,
                stock: totalVarStock,
                stock_physical: phys,
                stock_virtual: virt,
                attributes: {
                  ...(v.attributes || {}),
                  stock_physical: phys,
                  stock_virtual: virt
                }
              }
            : v
        );
        const totalStock = updatedVariants.reduce((acc, v) => acc + v.stock, 0);
        const totalPhys = updatedVariants.reduce((acc, v) => acc + (v.stock_physical || 0), 0);
        const totalVirt = updatedVariants.reduce((acc, v) => acc + (v.stock_virtual || 0), 0);

        return {
          ...p,
          variants: updatedVariants,
          stock: totalStock,
          stock_physical: totalPhys,
          stock_virtual: totalVirt
        };
      })
    );
  }

  /**
   * Returns only brands that belong to the selected category.
   * If no category is chosen, returns all available brands in the store.
   * If a category is chosen, returns ONLY brands assigned to that category (or its taxonomy branch)
   * in the database, plus brands of products currently in that category.
   * Never falls back to returning all store brands when a category is specified.
   */
  getBrandsByCategory(category?: string): string[] {
    if (!category) {
      return this.brands();
    }

    const catNormalized = category.toLowerCase().trim();
    const categories = this.rawCategoriesSignal();
    const brands = this.rawBrandsSignal();

    // 1. Locate category in taxonomy
    const targetCat = categories.find(
      (c) => c.name.toLowerCase() === catNormalized || c.slug?.toLowerCase() === catNormalized || c.id === category
    );

    // Collect related category IDs (target, parent, and child subcategories)
    const relatedCatIds = new Set<string>();
    if (targetCat) {
      relatedCatIds.add(targetCat.id);
      if (targetCat.parent_id) {
        relatedCatIds.add(targetCat.parent_id);
        for (const c of categories) {
          if (c.parent_id === targetCat.parent_id) {
            relatedCatIds.add(c.id);
          }
        }
      } else {
        for (const c of categories) {
          if (c.parent_id === targetCat.id) {
            relatedCatIds.add(c.id);
          }
        }
      }
    }

    // 2. Brands registered in DB taxonomy for this category
    const dbBrands = brands
      .filter((b) => b.is_active !== false)
      .filter((b) => {
        const catIds = Array.isArray(b.category_ids) && b.category_ids.length > 0
          ? b.category_ids
          : (b.category_id ? [b.category_id] : []);
        return catIds.some((id) => relatedCatIds.has(id));
      })
      .map((b) => b.name);

    // 3. Brands of products currently in this category
    const productBrands = this.products()
      .filter((p) => {
        if (p.category.toLowerCase() === catNormalized) return true;
        if (p.subCategory && p.subCategory.toLowerCase() === catNormalized) return true;
        if (targetCat) {
          const pCat = categories.find((c) => c.name.toLowerCase() === p.category.toLowerCase());
          if (pCat && relatedCatIds.has(pCat.id)) return true;
        }
        return false;
      })
      .map((p) => p.brand);

    // Strictly union matching brands for this category
    return Array.from(new Set([...dbBrands, ...productBrands])).filter(Boolean).sort();
  }

  getProductBySlug(slug: string): Product | undefined {
    return this.products().find((p) => p.slug === slug);
  }

  getProductById(id: string): Product | undefined {
    return this.products().find((p) => p.id === id);
  }

  getRelatedProducts(product: Product, limit = 3): Product[] {
    return this.products()
      .filter((p) => p.id !== product.id && (p.category === product.category || p.brand === product.brand))
      .slice(0, limit);
  }

  /**
   * Devuelve las marcas destacadas registradas en la base de datos (ordenadas por cantidad de productos).
   */
  getFeaturedBrands(limit = 8): SearchBrandResult[] {
    return this.indexedBrands()
      .slice(0, limit)
      .map((b) => ({
        id: b.id,
        name: b.name,
        slug: b.slug,
        productCount: b.productCount,
        categories: b.categories,
        initials: b.initials,
        score: b.productCount
      }));
  }

  /**
   * Calcula la relevancia de un producto frente a una consulta normalizada.
   * Devuelve 0 si no coincide con todos los tokens de búsqueda.
   */
  private scoreIndexedProduct(
    item: IndexedProduct,
    queryNorm: string,
    queryCompact: string,
    tokens: string[]
  ): number {
    if (!queryNorm) return 1;

    let score = 0;

    // Coincidencias exactas o de frase completa
    if (queryCompact.length >= 3 && item.skusCompact === queryCompact) {
      score += 220;
    } else if (queryCompact.length >= 3 && item.skusCompact.includes(queryCompact)) {
      score += 130;
    }

    if (item.nameNorm === queryNorm) {
      score += 200;
    } else if (item.nameNorm.startsWith(queryNorm)) {
      score += 140;
    } else if (item.nameNorm.includes(queryNorm)) {
      score += 100;
    } else if (queryCompact.length >= 3 && item.compactName.includes(queryCompact)) {
      score += 95;
    }

    if (item.brandNorm === queryNorm) {
      score += 120;
    } else if (item.brandNorm.startsWith(queryNorm)) {
      score += 90;
    } else if (item.brandNorm.includes(queryNorm)) {
      score += 65;
    }

    if (item.categoryNorm.includes(queryNorm)) {
      score += 55;
    }

    // Todos los tokens deben coincidir en algún campo relevante (o por coincidencia aproximada)
    for (const token of tokens) {
      const compactToken = token.replace(/[^a-z0-9]/g, '');
      let tokenScore = 0;

      if (item.nameNorm.includes(token)) {
        tokenScore = Math.max(tokenScore, item.nameNorm.startsWith(token) ? 45 : 32);
      }
      if (item.brandNorm.includes(token)) {
        tokenScore = Math.max(tokenScore, item.brandNorm === token ? 42 : 28);
      }
      if (
        item.skusNorm.includes(token) ||
        (compactToken.length >= 3 && item.skusCompact.includes(compactToken))
      ) {
        tokenScore = Math.max(tokenScore, 36);
      }
      if (item.categoryNorm.includes(token)) {
        tokenScore = Math.max(tokenScore, 22);
      }
      if (item.variantNamesNorm.includes(token)) {
        tokenScore = Math.max(tokenScore, 16);
      }
      if (item.tagsNorm.includes(token)) {
        tokenScore = Math.max(tokenScore, 14);
      }
      if (item.specsNorm.includes(token)) {
        tokenScore = Math.max(tokenScore, 12);
      }
      if (item.descNorm.includes(token)) {
        tokenScore = Math.max(tokenScore, 8);
      }

      // Tolerancia a 1 error tipográfico para tokens de al menos 4 caracteres
      if (tokenScore === 0 && compactToken.length >= 4) {
        const fuzzyHit = item.allWords.some(
          (w) => w.startsWith(compactToken) || isWithinOneEdit(compactToken, w)
        );
        if (fuzzyHit) {
          tokenScore = 10;
        }
      }

      if (tokenScore === 0) {
        return 0;
      }
      score += tokenScore;
    }

    // Priorizar ligeramente productos disponibles en stock
    if (item.product.stock > 0) {
      score += 8;
    }

    return score;
  }

  /**
   * Motor de búsqueda unificado para el buscador del menú principal:
   * busca simultáneamente marcas registradas en la BD, categorías y productos con ranking de relevancia.
   */
  searchCatalog(
    rawQuery: string,
    limits: { maxBrands?: number; maxCategories?: number; maxProducts?: number } = {}
  ): CatalogSearchResults {
    const maxBrands = limits.maxBrands ?? 6;
    const maxCategories = limits.maxCategories ?? 3;
    const maxProducts = limits.maxProducts ?? 6;

    const queryNorm = normalizeSearchText(rawQuery);
    if (!queryNorm) {
      return {
        brands: this.getFeaturedBrands(maxBrands),
        categories: [],
        products: [],
        totalProducts: 0
      };
    }

    const queryCompact = normalizeCompactText(rawQuery);
    const tokens = queryNorm.split(/\s+/).filter(Boolean);

    // 1. Buscar marcas registradas en la BD
    const matchedBrands: SearchBrandResult[] = [];
    for (const b of this.indexedBrands()) {
      let score = 0;

      if (b.nameNorm === queryNorm || (queryCompact.length >= 2 && b.compactName === queryCompact)) {
        score += 200;
      } else if (
        b.nameNorm.startsWith(queryNorm) ||
        (queryCompact.length >= 2 && b.compactName.startsWith(queryCompact))
      ) {
        score += 140;
      } else if (
        b.nameNorm.includes(queryNorm) ||
        (queryCompact.length >= 2 && b.compactName.includes(queryCompact))
      ) {
        score += 95;
      }

      let allTokensMatched = true;
      for (const token of tokens) {
        const compactToken = token.replace(/[^a-z0-9]/g, '');
        if (
          b.nameNorm.includes(token) ||
          (compactToken.length >= 2 && b.compactName.includes(compactToken))
        ) {
          score += 35;
        } else if (b.categoriesNorm.includes(token)) {
          score += 14;
        } else if (
          compactToken.length >= 4 &&
          b.nameNorm
            .split(/[^a-z0-9]+/)
            .some((w) => w.length >= 3 && isWithinOneEdit(compactToken, w))
        ) {
          score += 18;
        } else {
          allTokensMatched = false;
          break;
        }
      }

      if (allTokensMatched && score > 0) {
        // Pequeño impulso si tiene productos activos registrados
        score += Math.min(b.productCount, 20);
        matchedBrands.push({
          id: b.id,
          name: b.name,
          slug: b.slug,
          productCount: b.productCount,
          categories: b.categories,
          initials: b.initials,
          score
        });
      }
    }

    matchedBrands.sort(
      (a, b) =>
        b.score - a.score || b.productCount - a.productCount || a.name.localeCompare(b.name, 'es')
    );

    // 2. Buscar categorías registradas en la BD
    const activeProducts = this.products();
    const matchedCategories: SearchCategoryResult[] = [];
    for (const catName of this.categories()) {
      const catNorm = normalizeSearchText(catName);
      if (!catNorm) continue;

      let score = 0;
      if (catNorm === queryNorm) score = 160;
      else if (catNorm.startsWith(queryNorm)) score = 110;
      else if (catNorm.includes(queryNorm)) score = 75;
      else if (tokens.every((t) => catNorm.includes(t))) score = 50;

      if (score > 0) {
        const productCount = activeProducts.filter(
          (p) =>
            normalizeSearchText(p.category) === catNorm ||
            (p.subCategory && normalizeSearchText(p.subCategory) === catNorm)
        ).length;
        matchedCategories.push({ name: catName, productCount, score });
      }
    }
    matchedCategories.sort(
      (a, b) =>
        b.score - a.score || b.productCount - a.productCount || a.name.localeCompare(b.name, 'es')
    );

    // 3. Buscar productos con ranking de relevancia
    const scoredProducts: Array<{ product: Product; score: number }> = [];
    for (const item of this.indexedProducts()) {
      const score = this.scoreIndexedProduct(item, queryNorm, queryCompact, tokens);
      if (score > 0) {
        scoredProducts.push({ product: item.product, score });
      }
    }

    scoredProducts.sort(
      (a, b) =>
        b.score - a.score ||
        (b.product.stock > 0 ? 1 : 0) - (a.product.stock > 0 ? 1 : 0) ||
        a.product.name.localeCompare(b.product.name, 'es')
    );

    return {
      brands: matchedBrands.slice(0, maxBrands),
      categories: matchedCategories.slice(0, maxCategories),
      products: scoredProducts.slice(0, maxProducts).map((s) => s.product),
      totalProducts: scoredProducts.length
    };
  }

  filterProducts(filter: ProductFilter, searchQuery = ''): Product[] {
    const queryNorm = normalizeSearchText(searchQuery);
    const queryCompact = normalizeCompactText(searchQuery);
    const tokens = queryNorm ? queryNorm.split(/\s+/).filter(Boolean) : [];
    const categories = this.rawCategoriesSignal();

    let relatedCatNames: Set<string> | null = null;
    if (filter.category) {
      const catNormalized = normalizeSearchText(filter.category);
      const targetCat = categories.find(
        (c) =>
          normalizeSearchText(c.name) === catNormalized ||
          normalizeSearchText(c.slug || '') === catNormalized ||
          c.id === filter.category
      );
      if (targetCat) {
        relatedCatNames = new Set<string>();
        relatedCatNames.add(normalizeSearchText(targetCat.name));
        if (targetCat.parent_id) {
          const parent = categories.find((c) => c.id === targetCat.parent_id);
          if (parent) relatedCatNames.add(normalizeSearchText(parent.name));
        } else {
          for (const c of categories) {
            if (c.parent_id === targetCat.id) {
              relatedCatNames.add(normalizeSearchText(c.name));
            }
          }
        }
      }
    }

    const brandFiltersNorm =
      filter.brand && filter.brand.length > 0
        ? new Set(filter.brand.map((b) => normalizeSearchText(b)))
        : null;

    const scoredResults: Array<{ product: Product; score: number }> = [];

    for (const item of this.indexedProducts()) {
      const product = item.product;

      if (filter.category) {
        const pCat = normalizeSearchText(product.category);
        const pSubCat = product.subCategory ? normalizeSearchText(product.subCategory) : '';
        const target = normalizeSearchText(filter.category);
        const matchesDirect = pCat === target || pSubCat === target;
        const matchesHierarchy = relatedCatNames
          ? relatedCatNames.has(pCat) || (!!pSubCat && relatedCatNames.has(pSubCat))
          : false;
        if (!matchesDirect && !matchesHierarchy) continue;
      }

      if (brandFiltersNorm && !brandFiltersNorm.has(item.brandNorm)) continue;

      const priceWithTax = this.taxService.calculatePriceWithTax(product.price);
      if (filter.minPrice !== undefined && priceWithTax < filter.minPrice) continue;
      if (filter.maxPrice !== undefined && priceWithTax > filter.maxPrice) continue;
      if (filter.inStock && product.stock <= 0) continue;

      let score = 0;
      if (queryNorm) {
        score = this.scoreIndexedProduct(item, queryNorm, queryCompact, tokens);
        if (score === 0) continue;
      }

      scoredResults.push({ product, score });
    }

    scoredResults.sort((a, b) => {
      if (filter.sortBy === 'price-asc') return a.product.price - b.product.price;
      if (filter.sortBy === 'price-desc') return b.product.price - a.product.price;
      if (filter.sortBy === 'rating') return b.product.rating - a.product.rating;
      if (queryNorm && b.score !== a.score) return b.score - a.score;
      return 0;
    });

    return scoredResults.map((entry) => entry.product);
  }
}
