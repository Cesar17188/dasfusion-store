-- ============================================================================
-- MIGRATION: Permitir eliminar productos y variantes sin bloqueo de claves
--            foráneas (ON DELETE SET NULL en pedidos, ON DELETE CASCADE en
--            variantes/bundles) + Políticas RLS de DELETE/UPDATE.
-- Ejecutar una sola vez en el SQL Editor de Supabase.
-- ============================================================================

-- 1. Hacer nullable `variant_id` en sales_order_items y cambiar FK a ON DELETE SET NULL
--    (conserva el historial de pedidos y montos, permitiendo eliminar productos/variantes)
ALTER TABLE public.sales_order_items
  ALTER COLUMN variant_id DROP NOT NULL;

ALTER TABLE public.sales_order_items
  DROP CONSTRAINT IF EXISTS sales_order_items_variant_id_fkey;

ALTER TABLE public.sales_order_items
  ADD CONSTRAINT sales_order_items_variant_id_fkey
  FOREIGN KEY (variant_id)
  REFERENCES public.product_variants(id)
  ON DELETE SET NULL;

-- 2. Hacer nullable `variant_id` en purchase_order_items y cambiar FK a ON DELETE SET NULL
ALTER TABLE public.purchase_order_items
  ALTER COLUMN variant_id DROP NOT NULL;

ALTER TABLE public.purchase_order_items
  DROP CONSTRAINT IF EXISTS purchase_order_items_variant_id_fkey;

ALTER TABLE public.purchase_order_items
  ADD CONSTRAINT purchase_order_items_variant_id_fkey
  FOREIGN KEY (variant_id)
  REFERENCES public.product_variants(id)
  ON DELETE SET NULL;

-- 3. Cambiar FKs de product_bundle_items a ON DELETE CASCADE
ALTER TABLE public.product_bundle_items
  DROP CONSTRAINT IF EXISTS product_bundle_items_parent_variant_id_fkey;

ALTER TABLE public.product_bundle_items
  ADD CONSTRAINT product_bundle_items_parent_variant_id_fkey
  FOREIGN KEY (parent_variant_id)
  REFERENCES public.product_variants(id)
  ON DELETE CASCADE;

ALTER TABLE public.product_bundle_items
  DROP CONSTRAINT IF EXISTS product_bundle_items_child_variant_id_fkey;

ALTER TABLE public.product_bundle_items
  ADD CONSTRAINT product_bundle_items_child_variant_id_fkey
  FOREIGN KEY (child_variant_id)
  REFERENCES public.product_variants(id)
  ON DELETE CASCADE;

-- 4. Cambiar FK de product_variants -> products a ON DELETE CASCADE
ALTER TABLE public.product_variants
  DROP CONSTRAINT IF EXISTS product_variants_product_id_fkey;

ALTER TABLE public.product_variants
  ADD CONSTRAINT product_variants_product_id_fkey
  FOREIGN KEY (product_id)
  REFERENCES public.products(id)
  ON DELETE CASCADE;

-- 5. Asegurar políticas RLS de DELETE y UPDATE necesarias
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'products' AND policyname = 'Permitir eliminar productos'
  ) THEN
    CREATE POLICY "Permitir eliminar productos"
      ON public.products FOR DELETE USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'product_variants' AND policyname = 'Permitir eliminar variantes de productos'
  ) THEN
    CREATE POLICY "Permitir eliminar variantes de productos"
      ON public.product_variants FOR DELETE USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'sales_order_items' AND policyname = 'Permitir actualizar items de pedidos al borrar producto'
  ) THEN
    CREATE POLICY "Permitir actualizar items de pedidos al borrar producto"
      ON public.sales_order_items FOR UPDATE USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'sales_order_items' AND policyname = 'Permitir eliminar items de pedidos al borrar producto'
  ) THEN
    CREATE POLICY "Permitir eliminar items de pedidos al borrar producto"
      ON public.sales_order_items FOR DELETE USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_order_items' AND policyname = 'Permitir actualizar items de compra al borrar producto'
  ) THEN
    CREATE POLICY "Permitir actualizar items de compra al borrar producto"
      ON public.purchase_order_items FOR UPDATE USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_order_items' AND policyname = 'Permitir eliminar items de compra al borrar producto'
  ) THEN
    CREATE POLICY "Permitir eliminar items de compra al borrar producto"
      ON public.purchase_order_items FOR DELETE USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'product_bundle_items' AND policyname = 'Permitir eliminar items de bundle al borrar producto'
  ) THEN
    CREATE POLICY "Permitir eliminar items de bundle al borrar producto"
      ON public.product_bundle_items FOR DELETE USING (true);
  END IF;
END $$;
