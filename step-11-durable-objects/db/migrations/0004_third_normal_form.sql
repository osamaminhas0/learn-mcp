-- 0004: third normal form (3NF). Rule: no column depends on another non-key column.
-- Broken in orders_2nf by: customer_name and customer_city, which depend on
-- customer_email (a non-key column), not on the order. That is why one customer can
-- show two cities: each order keeps its own copy. Fix: a customers table, with
-- orders pointing at it.
-- Categories get their own table too, so a category is named once and products
-- point at it; renaming a category is then one update.
--
-- These are the business tables the MCP tools read. Every row belongs to a company
-- (org_id), and the company is part of every primary key and every foreign key, so
-- no row can point at another company's row.
--
-- The copy we keep ON PURPOSE: order_items.unit_price. The catalog price lives in
-- products.list_price, but an order must keep the price it was sold at, even after
-- the catalog price changes (two products rose in price in July).

CREATE TABLE categories (
  org_id      text NOT NULL,
  category_id integer GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE products (
  org_id      text NOT NULL,
  product_id  integer GENERATED ALWAYS AS IDENTITY,
  category_id integer NOT NULL,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  list_price  numeric(10, 2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name),
  FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE customers (
  org_id      text NOT NULL,
  customer_id integer GENERATED ALWAYS AS IDENTITY,
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  email       text NOT NULL CHECK (email LIKE '_%@_%'),
  city        text NOT NULL,
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE orders (
  org_id      text NOT NULL,
  order_id    integer GENERATED ALWAYS AS IDENTITY,
  order_ref   text NOT NULL,
  customer_id integer NOT NULL,
  order_date  date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, order_ref),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
  org_id     text NOT NULL,
  order_id   integer NOT NULL,
  product_id integer NOT NULL,
  quantity   integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- Indexes for the foreign keys and the date filters the tools use.
CREATE INDEX orders_customer_idx ON orders (org_id, customer_id);
CREATE INDEX orders_date_idx ON orders (org_id, order_date);
CREATE INDEX order_items_product_idx ON order_items (org_id, product_id);

-- Move the data. Natural keys (names, emails, order refs) find the new ids.
INSERT INTO categories (org_id, name)
SELECT DISTINCT org_id, category FROM staging.products_2nf;

-- The catalog price is the latest price the product was sold at.
INSERT INTO products (org_id, category_id, name, list_price)
SELECT p.org_id, c.category_id, p.product_name,
       (SELECT i.unit_price
          FROM staging.order_items_2nf i JOIN staging.orders_2nf o USING (org_id, order_ref)
         WHERE i.org_id = p.org_id AND i.product_name = p.product_name
         ORDER BY o.order_date DESC, o.order_ref DESC LIMIT 1)
FROM staging.products_2nf p
JOIN categories c ON c.org_id = p.org_id AND c.name = p.category;

-- One row per customer. Their city is the one on their most recent order: the sheet
-- disagrees with itself, and the newest order is the best guess at the truth.
INSERT INTO customers (org_id, name, email, city)
SELECT DISTINCT ON (org_id, customer_email) org_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_email, order_date DESC, order_ref DESC;

INSERT INTO orders (org_id, order_ref, customer_id, order_date)
SELECT o.org_id, o.order_ref, c.customer_id, o.order_date
FROM staging.orders_2nf o
JOIN customers c ON c.org_id = o.org_id AND c.email = o.customer_email;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT i.org_id, o.order_id, p.product_id, i.quantity, i.unit_price
FROM staging.order_items_2nf i
JOIN orders o ON o.org_id = i.org_id AND o.order_ref = i.order_ref
JOIN products p ON p.org_id = i.org_id AND p.name = i.product_name;
