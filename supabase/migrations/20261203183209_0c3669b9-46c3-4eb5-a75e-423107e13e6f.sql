CREATE OR REPLACE FUNCTION public.place_distributor_order(
  p_distributor_id uuid,
  p_doctor_id uuid,
  p_order_date date,
  p_items jsonb
)
RETURNS TABLE(order_id uuid, total_amount numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_order_id uuid;
  v_total numeric := 0;
  v_item jsonb;
  v_product_id uuid;
  v_quantity integer;
  v_stock integer;
  v_ptr numeric;
  v_items jsonb := '[]'::jsonb;
BEGIN
  IF v_user_id IS NULL OR NOT (public.is_admin() OR public.has_role(v_user_id, 'mr'::public.user_role)) THEN
    RAISE EXCEPTION 'Only signed-in admins and medical representatives can place distributor orders';
  END IF;

  IF p_distributor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public."Distributors" d WHERE d.id = p_distributor_id
  ) THEN
    RAISE EXCEPTION 'Select a valid distributor';
  END IF;

  IF p_order_date IS NULL THEN
    RAISE EXCEPTION 'Order date is required';
  END IF;

  IF p_doctor_id IS NOT NULL AND NOT public.is_admin() AND NOT EXISTS (
    SELECT 1 FROM public.doctors d
    WHERE d.id = p_doctor_id AND d.assigned_mr_id = v_user_id
  ) THEN
    RAISE EXCEPTION 'You can only place orders for doctors assigned to your account';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Add at least one product to the order';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) AS items(value) LOOP
    IF jsonb_typeof(v_item) <> 'object'
      OR COALESCE(v_item->>'product_id', '') = ''
      OR COALESCE(v_item->>'quantity', '') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Each order item needs a product and a whole-number quantity';
    END IF;

    v_product_id := (v_item->>'product_id')::uuid;
    v_quantity := (v_item->>'quantity')::integer;
    IF v_quantity < 1 THEN
      RAISE EXCEPTION 'Order quantities must be at least one';
    END IF;

    SELECT dp.quantity, dp.ptr
      INTO v_stock, v_ptr
      FROM public.distributor_products dp
      JOIN public.products p ON p.id = dp.product_id
     WHERE dp.distributor_id = p_distributor_id
       AND dp.product_id = v_product_id
       AND p.product_type = 'regular'
     FOR UPDATE OF dp;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'This product is not stocked by the selected distributor';
    END IF;

    IF v_stock < v_quantity THEN
      RAISE EXCEPTION 'Not enough distributor stock for the requested quantity';
    END IF;

    UPDATE public.distributor_products dp
       SET quantity = dp.quantity - v_quantity
     WHERE dp.distributor_id = p_distributor_id
       AND dp.product_id = v_product_id
       AND dp.quantity >= v_quantity;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Stock changed while placing this order; refresh and try again';
    END IF;

    v_total := v_total + (v_ptr * v_quantity);
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'product_id', v_product_id,
      'quantity', v_quantity,
      'unit_price', v_ptr,
      'scheme', NULLIF(v_item->>'scheme', '')
    ));
  END LOOP;

  INSERT INTO public.orders (pharmacy_id, doctor_id, mr_id, order_date, quantity, unit_price, total_amount)
  VALUES (p_distributor_id, p_doctor_id, v_user_id, p_order_date, 1, v_total, v_total)
  RETURNING id INTO v_order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) AS items(value) LOOP
    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price, scheme)
    VALUES (
      v_order_id,
      (v_item->>'product_id')::uuid,
      (v_item->>'quantity')::integer,
      (v_item->>'unit_price')::numeric,
      NULLIF(v_item->>'scheme', '')
    );
  END LOOP;

  RETURN QUERY SELECT v_order_id, v_total;
END;
$$;

REVOKE ALL ON FUNCTION public.place_distributor_order(uuid, uuid, date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_distributor_order(uuid, uuid, date, jsonb) TO authenticated;