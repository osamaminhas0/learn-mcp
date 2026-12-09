-- 0003: second normal form (2NF). Rule: with a composite key, every other column
-- depends on the WHOLE key, not on part of it.
-- The 1NF key is (org_id, order_ref, product_name). Broken by:
--   order_date, customer_name, customer_email, customer_city depend on the order alone;
--   category depends on the product alone.
-- Only quantity and unit_price depend on the whole key (this product in this order).
-- Fix: split into orders, products and the order lines that join them.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_ref      text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_ref)
);

CREATE TABLE staging.products_2nf (
  org_id       text NOT NULL,
  product_name text NOT NULL,
  category     text NOT NULL,
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_items_2nf (
  org_id       text NOT NULL,
  order_ref    text NOT NULL,
  product_name text NOT NULL,
  quantity     integer NOT NULL CHECK (quantity > 0),
  unit_price   numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_ref, product_name),
  FOREIGN KEY (org_id, order_ref) REFERENCES staging.orders_2nf (org_id, order_ref),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- Every line of one order carries the same date and customer, so DISTINCT gives
-- exactly one row per order (the primary key would refuse a second one).
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_ref, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

INSERT INTO staging.products_2nf
SELECT DISTINCT org_id, product_name, category
FROM staging.sales_1nf;

INSERT INTO staging.order_items_2nf
SELECT org_id, order_ref, product_name, quantity, unit_price
FROM staging.sales_1nf;
