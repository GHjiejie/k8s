package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

const defaultDatabaseURL = "postgres://fruit_store:fruit_store@localhost:5432/fruit_store?sslmode=disable"

// PostgresStore is the production commerce store. Products, carts, inventory,
// orders, and order snapshots all live in PostgreSQL.
type PostgresStore struct {
	db  *sql.DB
	now func() time.Time
}

// OpenPostgres opens the database, creates the schema, and seeds the catalog
// without resetting existing inventory or customer data.
func OpenPostgres(ctx context.Context, databaseURL string) (*PostgresStore, error) {
	if databaseURL == "" {
		databaseURL = defaultDatabaseURL
	}

	db, err := sql.Open("pgx", databaseURL)
	if err != nil {
		return nil, fmt.Errorf("open postgres: %w", err)
	}

	commerce := &PostgresStore{db: db, now: time.Now}
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping postgres: %w", err)
	}
	if err := commerce.migrate(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("migrate postgres: %w", err)
	}
	return commerce, nil
}

func (s *PostgresStore) Close() error {
	return s.db.Close()
}

func (s *PostgresStore) Database() *sql.DB {
	return s.db
}

func (s *PostgresStore) Ready() error {
	return s.db.PingContext(context.Background())
}

func (s *PostgresStore) migrate(ctx context.Context) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	statements := []string{
		`CREATE TABLE IF NOT EXISTS products (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			category_id TEXT NOT NULL,
			category_name TEXT NOT NULL,
			package_name TEXT NOT NULL,
			price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
			stock INTEGER NOT NULL CHECK (stock >= 0),
			illustration TEXT NOT NULL,
			sort_order INTEGER NOT NULL UNIQUE
		)`,
		`CREATE TABLE IF NOT EXISTS carts (
			id TEXT PRIMARY KEY,
			updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
		)`,
		`CREATE TABLE IF NOT EXISTS cart_items (
			cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
			product_id TEXT NOT NULL REFERENCES products(id),
			quantity INTEGER NOT NULL CHECK (quantity > 0),
			PRIMARY KEY (cart_id, product_id)
		)`,
		`CREATE TABLE IF NOT EXISTS orders (
			order_number TEXT PRIMARY KEY,
			recipient TEXT NOT NULL,
			mobile TEXT NOT NULL,
			address TEXT NOT NULL,
			payment_method TEXT NOT NULL,
			status TEXT NOT NULL,
			created_at TIMESTAMPTZ NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS order_items (
			order_number TEXT NOT NULL REFERENCES orders(order_number) ON DELETE CASCADE,
			line_index INTEGER NOT NULL,
			product_id TEXT NOT NULL,
			name TEXT NOT NULL,
			package_name TEXT NOT NULL,
			quantity INTEGER NOT NULL CHECK (quantity > 0),
			unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
			line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0),
			PRIMARY KEY (order_number, line_index)
		)`,
		`CREATE TABLE IF NOT EXISTS users (
			id TEXT PRIMARY KEY,
			email TEXT NOT NULL UNIQUE,
			display_name TEXT NOT NULL,
			password_hash TEXT NOT NULL,
			created_at TIMESTAMPTZ NOT NULL,
			updated_at TIMESTAMPTZ NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS user_sessions (
			token_hash BYTEA PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			created_at TIMESTAMPTZ NOT NULL,
			expires_at TIMESTAMPTZ NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS user_sessions_user_id_idx ON user_sessions(user_id)`,
		`CREATE INDEX IF NOT EXISTS user_sessions_expires_at_idx ON user_sessions(expires_at)`,
	}
	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}

	for order, product := range newWithClock(time.Now).products {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO products
				(id, name, category_id, category_name, package_name, price_cents, stock, illustration, sort_order)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			ON CONFLICT (id) DO UPDATE SET
				name = EXCLUDED.name,
				category_id = EXCLUDED.category_id,
				category_name = EXCLUDED.category_name,
				package_name = EXCLUDED.package_name,
				price_cents = EXCLUDED.price_cents,
				illustration = EXCLUDED.illustration,
				sort_order = EXCLUDED.sort_order`,
			product.ID, product.Name, product.CategoryID, product.CategoryName, product.Package,
			product.PriceCents, product.Stock, product.Illustration, order,
		); err != nil {
			return err
		}
	}

	return tx.Commit()
}

type sqlQuerier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func (s *PostgresStore) Products() ([]Product, error) {
	rows, err := s.db.QueryContext(context.Background(), `
		SELECT id, name, category_id, category_name, package_name, price_cents, stock, illustration
		FROM products
		ORDER BY sort_order`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	products := make([]Product, 0)
	for rows.Next() {
		var product Product
		if err := rows.Scan(
			&product.ID, &product.Name, &product.CategoryID, &product.CategoryName,
			&product.Package, &product.PriceCents, &product.Stock, &product.Illustration,
		); err != nil {
			return nil, err
		}
		products = append(products, product)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return products, nil
}

func (s *PostgresStore) CreateCart() (CartView, error) {
	id := newCartID()
	_, err := s.db.ExecContext(context.Background(), `INSERT INTO carts (id) VALUES ($1)`, id)
	if err != nil {
		return CartView{}, err
	}
	return CartView{ID: id, Items: []CartLine{}}, nil
}

func (s *PostgresStore) Cart(id string) (CartView, error) {
	return s.cartView(context.Background(), s.db, id)
}

func (s *PostgresStore) SetCartItem(cartID, productID string, quantity int) (CartView, error) {
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return CartView{}, err
	}
	defer func() { _ = tx.Rollback() }()

	exists, err := cartExists(ctx, tx, cartID)
	if err != nil {
		return CartView{}, err
	}
	if !exists {
		return CartView{}, cartNotFoundError(cartID)
	}

	var product Product
	err = tx.QueryRowContext(ctx, `
		SELECT id, name, category_id, category_name, package_name, price_cents, stock, illustration
		FROM products WHERE id = $1`, productID).Scan(
		&product.ID, &product.Name, &product.CategoryID, &product.CategoryName,
		&product.Package, &product.PriceCents, &product.Stock, &product.Illustration,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return CartView{}, &DomainError{
			Code:    "PRODUCT_NOT_FOUND",
			Message: "商品不存在",
			Details: map[string]any{"productId": productID},
		}
	}
	if err != nil {
		return CartView{}, err
	}
	if quantity < 0 {
		return CartView{}, &DomainError{
			Code:    "INVALID_QUANTITY",
			Message: "商品数量不能小于零",
			Details: map[string]any{"productId": productID},
		}
	}
	if quantity > product.Stock {
		return CartView{}, &DomainError{
			Code:    "INSUFFICIENT_STOCK",
			Message: product.Name + "库存不足",
			Details: map[string]any{"productId": product.ID, "available": product.Stock},
		}
	}

	if quantity == 0 {
		_, err = tx.ExecContext(ctx, `DELETE FROM cart_items WHERE cart_id = $1 AND product_id = $2`, cartID, productID)
	} else {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO cart_items (cart_id, product_id, quantity)
			VALUES ($1, $2, $3)
			ON CONFLICT (cart_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`, cartID, productID, quantity)
	}
	if err != nil {
		return CartView{}, err
	}
	if err := touchCart(ctx, tx, cartID, s.now().UTC()); err != nil {
		return CartView{}, err
	}

	view, err := s.cartView(ctx, tx, cartID)
	if err != nil {
		return CartView{}, err
	}
	if err := tx.Commit(); err != nil {
		return CartView{}, err
	}
	return view, nil
}

type checkoutLine struct {
	ProductID      string
	Name           string
	Package        string
	Quantity       int
	UnitPriceCents int
	Stock          int
}

func (s *PostgresStore) Checkout(cartID string, input CheckoutInput) (Order, error) {
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Order{}, err
	}
	defer func() { _ = tx.Rollback() }()

	exists, err := cartExists(ctx, tx, cartID)
	if err != nil {
		return Order{}, err
	}
	if !exists {
		return Order{}, &DomainError{Code: "CART_NOT_FOUND", Message: "购物车不存在或已过期"}
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT p.id, p.name, p.package_name, ci.quantity, p.price_cents, p.stock
		FROM cart_items ci
		JOIN products p ON p.id = ci.product_id
		WHERE ci.cart_id = $1
		ORDER BY p.sort_order
		FOR UPDATE OF p`, cartID)
	if err != nil {
		return Order{}, err
	}
	defer rows.Close()

	lines := make([]checkoutLine, 0)
	for rows.Next() {
		var line checkoutLine
		if err := rows.Scan(&line.ProductID, &line.Name, &line.Package, &line.Quantity, &line.UnitPriceCents, &line.Stock); err != nil {
			return Order{}, err
		}
		lines = append(lines, line)
	}
	if err := rows.Err(); err != nil {
		return Order{}, err
	}
	if len(lines) == 0 {
		return Order{}, &DomainError{Code: "CART_EMPTY", Message: "购物车为空"}
	}

	input.Recipient = strings.TrimSpace(input.Recipient)
	input.Mobile = strings.TrimSpace(input.Mobile)
	input.Address = strings.TrimSpace(input.Address)
	validPayment := input.PaymentMethod == "wechat" || input.PaymentMethod == "alipay" || input.PaymentMethod == "bank_card"
	if input.Recipient == "" || !mobilePattern.MatchString(input.Mobile) || input.Address == "" || !validPayment {
		return Order{}, &DomainError{Code: "INVALID_CHECKOUT", Message: "请填写有效的收货信息和支付方式"}
	}

	order := Order{
		OrderNumber:   newID("order"),
		Items:         make([]OrderLine, 0, len(lines)),
		Recipient:     input.Recipient,
		Mobile:        input.Mobile,
		Address:       input.Address,
		PaymentMethod: input.PaymentMethod,
		Status:        "paid",
		CreatedAt:     s.now().UTC(),
	}
	for _, line := range lines {
		if line.Quantity > line.Stock {
			return Order{}, &DomainError{
				Code:    "INSUFFICIENT_STOCK",
				Message: line.Name + "库存不足",
				Details: map[string]any{"productId": line.ProductID, "available": line.Stock},
			}
		}
		orderLine := OrderLine{
			ProductID:      line.ProductID,
			Name:           line.Name,
			Package:        line.Package,
			Quantity:       line.Quantity,
			UnitPriceCents: line.UnitPriceCents,
			LineTotalCents: line.UnitPriceCents * line.Quantity,
		}
		order.Items = append(order.Items, orderLine)
		order.TotalCents += orderLine.LineTotalCents
	}

	_, err = tx.ExecContext(ctx, `
		INSERT INTO orders
			(order_number, recipient, mobile, address, payment_method, status, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		order.OrderNumber, order.Recipient, order.Mobile, order.Address,
		order.PaymentMethod, order.Status, order.CreatedAt)
	if err != nil {
		return Order{}, err
	}
	for index, line := range order.Items {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO order_items
				(order_number, line_index, product_id, name, package_name, quantity, unit_price_cents, line_total_cents)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
			order.OrderNumber, index, line.ProductID, line.Name, line.Package,
			line.Quantity, line.UnitPriceCents, line.LineTotalCents); err != nil {
			return Order{}, err
		}
	}
	for _, line := range lines {
		result, err := tx.ExecContext(ctx, `
			UPDATE products SET stock = stock - $1
			WHERE id = $2 AND stock >= $1`, line.Quantity, line.ProductID)
		if err != nil {
			return Order{}, err
		}
		if affected, err := result.RowsAffected(); err != nil || affected != 1 {
			return Order{}, &DomainError{
				Code:    "INSUFFICIENT_STOCK",
				Message: line.Name + "库存不足",
				Details: map[string]any{"productId": line.ProductID},
			}
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM cart_items WHERE cart_id = $1`, cartID); err != nil {
		return Order{}, err
	}
	if err := touchCart(ctx, tx, cartID, s.now().UTC()); err != nil {
		return Order{}, err
	}
	if err := tx.Commit(); err != nil {
		return Order{}, err
	}
	return order, nil
}

func (s *PostgresStore) cartView(ctx context.Context, q sqlQuerier, id string) (CartView, error) {
	exists, err := cartExists(ctx, q, id)
	if err != nil {
		return CartView{}, err
	}
	if !exists {
		return CartView{}, cartNotFoundError(id)
	}

	rows, err := q.QueryContext(ctx, `
		SELECT p.id, p.name, p.package_name, p.illustration, ci.quantity,
		       p.stock, p.price_cents, p.price_cents * ci.quantity
		FROM cart_items ci
		JOIN products p ON p.id = ci.product_id
		WHERE ci.cart_id = $1
		ORDER BY p.sort_order`, id)
	if err != nil {
		return CartView{}, err
	}
	defer rows.Close()

	view := CartView{ID: id, Items: make([]CartLine, 0)}
	for rows.Next() {
		var line CartLine
		if err := rows.Scan(
			&line.ProductID, &line.Name, &line.Package, &line.Illustration,
			&line.Quantity, &line.AvailableStock, &line.UnitPriceCents, &line.LineTotalCents,
		); err != nil {
			return CartView{}, err
		}
		view.Items = append(view.Items, line)
		view.TotalCents += line.LineTotalCents
	}
	if err := rows.Err(); err != nil {
		return CartView{}, err
	}
	return view, nil
}

func cartExists(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, id string) (bool, error) {
	var exists bool
	err := q.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM carts WHERE id = $1)`, id).Scan(&exists)
	return exists, err
}

func touchCart(ctx context.Context, tx *sql.Tx, id string, now time.Time) error {
	_, err := tx.ExecContext(ctx, `
		UPDATE carts
		SET updated_at = GREATEST(updated_at + INTERVAL '1 microsecond', $2)
		WHERE id = $1`, id, now)
	return err
}
