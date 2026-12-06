-- ============================================================================
-- MIGRATION: Asegurar permisos RLS para eliminar productos y variantes
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'products'
      AND policyname = 'Permitir eliminar productos'
  ) THEN
    CREATE POLICY "Permitir eliminar productos"
      ON public.products
      FOR DELETE
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'product_variants'
      AND policyname = 'Permitir eliminar variantes de productos'
  ) THEN
    CREATE POLICY "Permitir eliminar variantes de productos"
      ON public.product_variants
      FOR DELETE
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'sales_order_items'
      AND policyname = 'Permitir eliminar items de pedidos al borrar producto'
  ) THEN
    CREATE POLICY "Permitir eliminar items de pedidos al borrar producto"
      ON public.sales_order_items
      FOR DELETE
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'purchase_order_items'
      AND policyname = 'Permitir eliminar items de compra al borrar producto'
  ) THEN
    CREATE POLICY "Permitir eliminar items de compra al borrar producto"
      ON public.purchase_order_items
      FOR DELETE
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'product_bundle_items'
      AND policyname = 'Permitir eliminar items de bundle al borrar producto'
  ) THEN
    CREATE POLICY "Permitir eliminar items de bundle al borrar producto"
      ON public.product_bundle_items
      FOR DELETE
      USING (true);
  END IF;
END $$;
