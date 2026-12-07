-- ============================================================================
-- MIGRATION: Habilitar Supabase Realtime (postgres_changes) en todas las tablas
--            de la tienda pública y el módulo de Administración.
-- Ejecutar una sola vez en el SQL Editor de Supabase para recibir eventos
-- WebSocket instantáneos en INSERT, UPDATE y DELETE.
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
  target_tables TEXT[] := ARRAY[
    'products',
    'product_variants',
    'categories',
    'brands',
    'promo_banners',
    'sales_orders',
    'sales_order_items',
    'purchase_orders',
    'purchase_order_items',
    'suppliers',
    'profiles',
    'crm_leads',
    'crm_interactions',
    'crm_support_tickets'
  ];
BEGIN
  FOREACH tbl IN ARRAY target_tables LOOP
    -- Solo aplicar si la tabla existe en el esquema public
    IF EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = tbl
    ) THEN
      -- REPLICA IDENTITY FULL asegura que DELETE envíe los datos completos en Realtime
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL;', tbl);

      -- Agregar la tabla a la publicación supabase_realtime si aún no está incluida
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
      END IF;
    END IF;
  END LOOP;
END $$;
