import { Injectable, PLATFORM_ID, inject } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { Database } from '../models/supabase.model';
import { environment } from '../../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class SupabaseService {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly isBrowser = isPlatformBrowser(this.platformId);

  private supabase: SupabaseClient<Database>;
  private publicSupabase: SupabaseClient<Database>;

  constructor() {
    if (this.isBrowser) {
      this.cleanExpiredLocalSession();
    }

    // En Node.js (Vercel SSR) permite usar variables de entorno SUPABASE_URL / SUPABASE_ANON_KEY
    // con fallback a environment.ts sin depender jamás de `window` ni `localStorage`.
    const serverEnv = !this.isBrowser && typeof process !== 'undefined' ? process.env : undefined;
    const supabaseUrl = serverEnv?.['SUPABASE_URL'] || environment.supabaseUrl;
    const supabaseAnonKey = serverEnv?.['SUPABASE_ANON_KEY'] || environment.supabaseAnonKey;

    if (!this.isBrowser) {
      // En SSR (Node.js): un único cliente anónimo completamente stateless, sin GoTrue/localStorage
      const serverClient = createClient<Database>(supabaseUrl, supabaseAnonKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false
        },
        global: {
          headers: {
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${supabaseAnonKey}`
          }
        }
      });
      this.supabase = serverClient;
      this.publicSupabase = serverClient;
      return;
    }

    // Cliente principal de autenticación y operaciones de usuario/admin en navegador
    this.supabase = createClient<Database>(
      supabaseUrl,
      supabaseAnonKey,
      {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true
        }
      }
    );

    // Cliente público en navegador para lecturas de catálogo usando anonKey directo
    // sin instanciar un segundo GoTrueClient ni depender del estado de sesión en localStorage
    this.publicSupabase = createClient<Database>(
      supabaseUrl,
      supabaseAnonKey,
      {
        accessToken: async () => supabaseAnonKey
      }
    );
  }

  /**
   * Si existe una sesión corrupta o caducada en localStorage sin refresh_token válido,
   * la limpia preventivamente para no provocar errores 401 (JWT expired) en PostgREST.
   */
  private cleanExpiredLocalSession(): void {
    if (!this.isBrowser || typeof window === 'undefined' || !window.localStorage) return;

    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            const expiresAt = parsed?.expires_at;
            const refreshToken = parsed?.refresh_token;
            const nowSec = Math.floor(Date.now() / 1000);
            if (!refreshToken || (expiresAt && expiresAt < nowSec)) {
              keysToRemove.push(key);
            }
          }
        }
      }
      keysToRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // Ignorar errores de acceso a localStorage
    }
  }

  get client(): SupabaseClient<Database> {
    return this.supabase;
  }

  get publicClient(): SupabaseClient<Database> {
    return this.publicSupabase;
  }

  get auth() {
    return this.supabase.auth;
  }

  get from() {
    return this.supabase.from.bind(this.supabase);
  }

  /**
   * Acceso directo de lectura pública usando siempre la anon key sin interferencia de sesiones caducadas
   */
  get publicFrom() {
    return this.publicSupabase.from.bind(this.publicSupabase);
  }

  get storage() {
    return this.supabase.storage;
  }

  /**
   * Devuelve el dominio base configurado para redirecciones de Supabase Auth
   * Prioriza https://store.dasfusion.ec en producción o el origin activo del navegador.
   */
  getSiteUrl(): string {
    if (this.isBrowser && typeof window !== 'undefined' && window.location?.origin) {
      const origin = window.location.origin;
      if (origin.includes('localhost') || origin.includes('127.0.0.1') || origin.includes('vercel.app')) {
        return origin;
      }
    }
    return environment.siteUrl || 'https://store.dasfusion.ec';
  }

  getRedirectUrl(path = '/catalog'): string {
    const base = this.getSiteUrl().replace(/\/+$/, '');
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    return `${base}${normalizedPath}`;
  }
}
