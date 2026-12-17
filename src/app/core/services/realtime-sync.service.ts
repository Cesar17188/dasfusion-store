import { Injectable, inject, signal, computed, OnDestroy, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { RealtimeChannel } from '@supabase/supabase-js';
import { SupabaseService } from './supabase.service';

export type SyncScope =
  | 'catalog'
  | 'banners'
  | 'tax'
  | 'orders'
  | 'purchases'
  | 'customers'
  | 'crm';

export type RealtimeConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'fallback';

const TABLE_TO_SCOPES: Record<string, SyncScope[]> = {
  products: ['catalog'],
  product_variants: ['catalog', 'tax'],
  categories: ['catalog'],
  brands: ['catalog'],
  promo_banners: ['banners'],
  sales_orders: ['orders'],
  sales_order_items: ['orders'],
  purchase_orders: ['purchases'],
  purchase_order_items: ['purchases'],
  suppliers: ['purchases'],
  profiles: ['customers'],
  crm_leads: ['crm'],
  crm_interactions: ['crm'],
  crm_support_tickets: ['crm']
};

const BROADCAST_CHANNEL_NAME = 'dasfusion_realtime_sync_v1';

@Injectable({
  providedIn: 'root'
})
export class RealtimeSyncService implements OnDestroy {
  private readonly supabase = inject(SupabaseService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly isBrowser = isPlatformBrowser(this.platformId);

  readonly connectionStatus = signal<RealtimeConnectionStatus>('connecting');
  readonly lastSyncedAt = signal<Date | null>(null);
  readonly isSyncing = signal<boolean>(false);

  readonly isLive = computed(() => this.connectionStatus() === 'connected');

  private readonly listeners = new Map<SyncScope, Set<() => void | Promise<void>>>();
  private readonly debounceTimers = new Map<SyncScope, ReturnType<typeof setTimeout>>();

  private channel: RealtimeChannel | null = null;
  private broadcastChannel: BroadcastChannel | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private lastVisibilitySyncAt = 0;

  private readonly handleVisibilityChange = () => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    const now = Date.now();
    if (now - this.lastVisibilitySyncAt > 3000) {
      this.lastVisibilitySyncAt = now;
      this.triggerAllRegisteredScopes();
    }
  };

  private readonly handleOnline = () => {
    this.triggerAllRegisteredScopes();
    if (this.connectionStatus() !== 'connected') {
      this.connectRealtimeChannel();
    }
  };

  constructor() {
    if (this.isBrowser) {
      this.initBroadcastChannel();
      this.connectRealtimeChannel();
      this.startFallbackPolling();
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
      window.addEventListener('online', this.handleOnline);
    }
  }

  /**
   * Registra un callback silencioso para sincronizar un dominio específico
   * cuando cambie la base de datos en tiempo real.
   */
  register(scope: SyncScope, callback: () => void | Promise<void>): () => void {
    let set = this.listeners.get(scope);
    if (!set) {
      set = new Set();
      this.listeners.set(scope, set);
    }
    set.add(callback);

    return () => {
      set?.delete(callback);
    };
  }

  /**
   * Notifica cambios locales inmediatamente a otras pestañas del navegador
   * (ej. pestaña de Admin -> pestaña de Tienda) sin esperar latencia de red.
   */
  notifyLocalChange(scopes: SyncScope | SyncScope[]): void {
    const scopeList = Array.isArray(scopes) ? scopes : [scopes];
    this.lastSyncedAt.set(new Date());
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage({
          type: 'sync',
          scopes: scopeList,
          timestamp: Date.now()
        });
      } catch {}
    }
  }

  /**
   * Fuerza una sincronización inmediata de todos los módulos registrados.
   */
  async triggerAllRegisteredScopes(): Promise<void> {
    const activeScopes = Array.from(this.listeners.keys());
    if (activeScopes.length === 0) return;

    this.isSyncing.set(true);
    try {
      const tasks: Array<void | Promise<void>> = [];
      for (const scope of activeScopes) {
        const callbacks = this.listeners.get(scope);
        if (!callbacks) continue;
        callbacks.forEach((cb) => {
          try {
            tasks.push(cb());
          } catch {}
        });
      }
      await Promise.allSettled(tasks);
      this.lastSyncedAt.set(new Date());
    } finally {
      this.isSyncing.set(false);
    }
  }

  private scheduleScopeSync(scope: SyncScope, delayMs = 250): void {
    const existingTimer = this.debounceTimers.get(scope);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(async () => {
      this.debounceTimers.delete(scope);
      const callbacks = this.listeners.get(scope);
      if (!callbacks || callbacks.size === 0) return;

      this.isSyncing.set(true);
      try {
        const tasks: Array<void | Promise<void>> = [];
        callbacks.forEach((cb) => {
          try {
            tasks.push(cb());
          } catch {}
        });
        await Promise.allSettled(tasks);
        this.lastSyncedAt.set(new Date());
      } finally {
        this.isSyncing.set(false);
      }
    }, delayMs);

    this.debounceTimers.set(scope, timer);
  }

  private initBroadcastChannel(): void {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
    try {
      this.broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      this.broadcastChannel.onmessage = (event: MessageEvent) => {
        const data = event.data;
        if (data?.type === 'sync' && Array.isArray(data.scopes)) {
          for (const scope of data.scopes as SyncScope[]) {
            this.scheduleScopeSync(scope, 100);
          }
        }
      };
    } catch {}
  }

  private connectRealtimeChannel(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.channel) {
      try {
        this.supabase.client.removeChannel(this.channel);
      } catch {}
      this.channel = null;
    }

    this.connectionStatus.set(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    const channel = this.supabase.client.channel('dasfusion-db-realtime');

    for (const table of Object.keys(TABLE_TO_SCOPES)) {
      channel.on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table
        },
        () => {
          const scopes = TABLE_TO_SCOPES[table] || [];
          for (const scope of scopes) {
            this.scheduleScopeSync(scope, 250);
          }
        }
      );
    }

    this.channel = channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        this.reconnectAttempts = 0;
        this.connectionStatus.set('connected');
        this.lastSyncedAt.set(new Date());
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        this.connectionStatus.set(this.reconnectAttempts >= 3 ? 'fallback' : 'reconnecting');
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || typeof window === 'undefined') return;
    this.reconnectAttempts += 1;
    const delay = Math.min(30000, 3000 * Math.pow(2, Math.min(this.reconnectAttempts - 1, 3)));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        this.connectRealtimeChannel();
      }
    }, delay);
  }

  /**
   * Respaldo silencioso periódico (solo mientras la pestaña está visible)
   * que garantiza actualización automática incluso si alguna tabla aún no tiene
   * habilitada la publicación `supabase_realtime` en PostgreSQL.
   */
  private startFallbackPolling(): void {
    if (this.fallbackPollTimer || typeof window === 'undefined') return;
    this.fallbackPollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      this.triggerAllRegisteredScopes();
    }, 20000);
  }

  ngOnDestroy(): void {
    if (!this.isBrowser) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.fallbackPollTimer) clearInterval(this.fallbackPollTimer);
    this.debounceTimers.forEach((t) => clearTimeout(t));
    this.debounceTimers.clear();

    if (this.channel) {
      try {
        this.supabase.client.removeChannel(this.channel);
      } catch {}
    }
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {}
    }
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('online', this.handleOnline);
  }
}
