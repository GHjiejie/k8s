package store

import (
	"context"
	"os"
	"testing"
)

func TestPostgresStorePersistsCommerceData(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}

	ctx := context.Background()
	commerce, err := OpenPostgres(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}

	products, err := commerce.Products()
	if err != nil {
		commerce.Close()
		t.Fatal(err)
	}
	initialStock := 0
	for _, product := range products {
		if product.ID == "apple-fuji" {
			initialStock = product.Stock
		}
	}
	if initialStock == 0 {
		commerce.Close()
		t.Fatal("seeded apple-fuji product was not found")
	}

	cart, err := commerce.CreateCart()
	if err != nil {
		commerce.Close()
		t.Fatal(err)
	}
	if _, err := commerce.SetCartItem(cart.ID, "apple-fuji", 1); err != nil {
		commerce.Close()
		t.Fatal(err)
	}
	if _, err := commerce.Checkout(cart.ID, CheckoutInput{
		Recipient:     "张三",
		Mobile:        "13800138000",
		Address:       "上海市浦东新区示例路 1 号",
		PaymentMethod: "wechat",
	}); err != nil {
		commerce.Close()
		t.Fatal(err)
	}

	if err := commerce.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenPostgres(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()

	products, err = reopened.Products()
	if err != nil {
		t.Fatal(err)
	}
	for _, product := range products {
		if product.ID == "apple-fuji" && product.Stock != initialStock-1 {
			t.Fatalf("persisted stock = %d, want %d", product.Stock, initialStock-1)
		}
	}

	cartAfterRestart, err := reopened.Cart(cart.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(cartAfterRestart.Items) != 0 || cartAfterRestart.TotalCents != 0 {
		t.Fatalf("persisted cart after checkout = %#v", cartAfterRestart)
	}

	var orderCount int
	if err := reopened.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM orders`).Scan(&orderCount); err != nil {
		t.Fatal(err)
	}
	if orderCount != 1 {
		t.Fatalf("persisted order count = %d, want 1", orderCount)
	}
}
