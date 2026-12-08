-- 0002: first normal form (1NF). Rule: one value per cell, no repeating groups.
-- Broken by: product_name, category, unit_price and quantity, which hold several
-- values ("Basmati Rice 5kg; Cooking Oil 5L") on some rows; and by every column
-- being text, so a date or a price can't be checked or added up.
-- Fix: one row per product per order, each value in its own typed cell.
-- The key is now (org_id, order_ref, product_name): an order holds each product once.

CREATE TABLE staging.sales_1nf (
  org_id         text NOT NULL,
  order_ref      text NOT NULL,
  product_name   text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  category       text NOT NULL,
  unit_price     numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  quantity       integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_ref, product_name)
);

-- unnest() with several arrays walks them side by side, so the 1st name goes with
-- the 1st category, the 1st price and the 1st quantity, and so on.
INSERT INTO staging.sales_1nf
SELECT f.org_id, f.order_ref, trim(x.product_name), f.order_date::date,
       f.customer_name, f.customer_email, f.customer_city,
       trim(x.category), trim(x.unit_price)::numeric, trim(x.quantity)::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, ';'),
  string_to_array(f.category, ';'),
  string_to_array(f.unit_price, ';'),
  string_to_array(f.quantity, ';')
) AS x(product_name, category, unit_price, quantity);
