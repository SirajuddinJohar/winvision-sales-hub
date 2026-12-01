DROP POLICY IF EXISTS "Authenticated users can insert stock history" ON public.product_stock_history;
CREATE POLICY "Users can insert their own stock history"
ON public.product_stock_history
FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = changed_by);