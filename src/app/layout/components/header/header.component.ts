import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  PLATFORM_ID,
  computed,
  inject,
  output,
  signal
} from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NavigationStart, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs/operators';
import { CartService } from '../../../core/services/cart.service';
import { AuthService } from '../../../core/services/auth.service';
import { ProductService, SearchBrandResult } from '../../../core/services/product.service';
import { TaxService } from '../../../core/services/tax.service';
import { Product } from '../../../core/models/product.model';
import { CurrencyFormatPipe } from '../../../shared/pipes/currency-format.pipe';

type HeaderSearchItem =
  | { type: 'brand'; brand: SearchBrandResult }
  | { type: 'category'; name: string }
  | { type: 'product'; product: Product };

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, RouterLinkActive, CurrencyFormatPipe],
  templateUrl: './header.component.html',
  styleUrl: './header.component.scss'
})
export class HeaderComponent {
  readonly cartService = inject(CartService);
  readonly authService = inject(AuthService);
  readonly productService = inject(ProductService);
  readonly taxService = inject(TaxService);

  private readonly router = inject(Router);
  private readonly elementRef = inject(ElementRef<HTMLElement>);
  private readonly destroyRef = inject(DestroyRef);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly isBrowser = isPlatformBrowser(this.platformId);

  readonly toggleSidebar = output<void>();

  protected readonly isSearchOpen = signal<boolean>(false);
  protected readonly searchQuery = signal<string>('');
  protected readonly isDropdownOpen = signal<boolean>(false);
  protected readonly activeIndex = signal<number>(-1);

  protected readonly hasQuery = computed<boolean>(() => this.searchQuery().trim().length > 0);

  protected readonly searchResults = computed(() =>
    this.productService.searchCatalog(this.searchQuery(), {
      maxBrands: 6,
      maxCategories: 3,
      maxProducts: 6
    })
  );

  protected readonly hasAnyResults = computed<boolean>(() => {
    const res = this.searchResults();
    return res.brands.length > 0 || res.categories.length > 0 || res.products.length > 0;
  });

  /**
   * Lista plana ordenada para navegación por teclado (Flechas Arriba/Abajo + Enter).
   */
  protected readonly navigableItems = computed<HeaderSearchItem[]>(() => {
    const res = this.searchResults();
    const items: HeaderSearchItem[] = [];
    for (const brand of res.brands) {
      items.push({ type: 'brand', brand });
    }
    for (const cat of res.categories) {
      items.push({ type: 'category', name: cat.name });
    }
    for (const product of res.products) {
      items.push({ type: 'product', product });
    }
    return items;
  });

  constructor() {
    this.router.events
      .pipe(
        filter((e) => e instanceof NavigationStart),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(() => {
        this.closeSearchDropdown();
        this.isSearchOpen.set(false);
      });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.isBrowser || !this.isDropdownOpen()) return;
    const target = event.target as Node | null;
    if (target && !this.elementRef.nativeElement.contains(target)) {
      this.closeSearchDropdown();
    }
  }

  onSearchToggle(): void {
    const nextState = !this.isSearchOpen();
    this.isSearchOpen.set(nextState);
    if (nextState) {
      this.ensureCatalogLoaded();
      this.isDropdownOpen.set(true);
    } else {
      this.closeSearchDropdown();
    }
  }

  onSearchFocus(): void {
    this.ensureCatalogLoaded();
    this.isDropdownOpen.set(true);
    this.activeIndex.set(-1);
  }

  onSearchInput(value: string): void {
    this.searchQuery.set(value);
    this.isDropdownOpen.set(true);
    this.activeIndex.set(-1);
    this.ensureCatalogLoaded();
  }

  clearSearch(event?: Event): void {
    event?.stopPropagation();
    this.searchQuery.set('');
    this.activeIndex.set(-1);
  }

  closeSearchDropdown(): void {
    this.isDropdownOpen.set(false);
    this.activeIndex.set(-1);
  }

  onSearchKeydown(event: KeyboardEvent): void {
    const items = this.navigableItems();

    if (event.key === 'Escape') {
      event.preventDefault();
      this.closeSearchDropdown();
      this.isSearchOpen.set(false);
      return;
    }

    if (event.key === 'ArrowDown') {
      if (items.length === 0) return;
      event.preventDefault();
      this.isDropdownOpen.set(true);
      this.activeIndex.update((idx) => (idx + 1) % items.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      if (items.length === 0) return;
      event.preventDefault();
      this.isDropdownOpen.set(true);
      this.activeIndex.update((idx) => (idx <= 0 ? items.length - 1 : idx - 1));
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      const idx = this.activeIndex();
      if (this.isDropdownOpen() && idx >= 0 && idx < items.length) {
        const selected = items[idx];
        if (selected.type === 'brand') {
          this.selectBrand(selected.brand.name);
        } else if (selected.type === 'category') {
          this.selectCategory(selected.name);
        } else {
          this.selectProduct(selected.product);
        }
        return;
      }
      this.submitFullSearch();
    }
  }

  submitFullSearch(): void {
    const query = this.searchQuery().trim();
    this.closeSearchDropdown();
    this.isSearchOpen.set(false);

    if (!query) {
      this.router.navigate(['/catalog']);
      return;
    }

    // Si la consulta coincide exactamente con una marca registrada, filtrar directamente por marca
    const res = this.searchResults();
    const exactBrand = res.brands.find(
      (b) => b.name.trim().toLowerCase() === query.toLowerCase() && b.productCount > 0
    );
    if (exactBrand) {
      this.router.navigate(['/catalog'], { queryParams: { brand: exactBrand.name } });
      return;
    }

    this.router.navigate(['/catalog'], { queryParams: { q: query } });
  }

  selectBrand(brandName: string): void {
    this.searchQuery.set(brandName);
    this.closeSearchDropdown();
    this.isSearchOpen.set(false);
    this.router.navigate(['/catalog'], { queryParams: { brand: brandName } });
  }

  selectCategory(categoryName: string): void {
    this.searchQuery.set('');
    this.closeSearchDropdown();
    this.isSearchOpen.set(false);
    this.router.navigate(['/catalog'], { queryParams: { category: categoryName } });
  }

  selectProduct(product: Product): void {
    this.closeSearchDropdown();
    this.isSearchOpen.set(false);
    this.router.navigate(['/catalog', product.slug]);
  }

  getBrandFlatIndex(brandIdx: number): number {
    return brandIdx;
  }

  getCategoryFlatIndex(catIdx: number): number {
    return this.searchResults().brands.length + catIdx;
  }

  getProductFlatIndex(prodIdx: number): number {
    const res = this.searchResults();
    return res.brands.length + res.categories.length + prodIdx;
  }

  getPrimarySku(product: Product): string | null {
    return product.variants?.[0]?.sku || null;
  }

  private ensureCatalogLoaded(): void {
    if (
      this.isBrowser &&
      this.productService.products().length === 0 &&
      !this.productService.isLoading()
    ) {
      this.productService.loadProductsFromDatabase();
    }
  }
}
