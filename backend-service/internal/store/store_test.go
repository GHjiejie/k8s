package store_test

import (
	"errors"
	"testing"

	"example.com/local-higress/backend-service/internal/store"
)

func TestCatalogHasApprovedProducts(t *testing.T) {
	s := store.New()
	products := s.Products()
	if len(products) != 20 {
		t.Fatalf("len = %d, want 20", len(products))
	}
	if products[0].ID != "mango" || products[0].PriceCents != 2990 || products[0].Stock != 12 {
		t.Fatalf("first = %#v", products[0])
	}
	if products[19].ID != "cherry" || products[19].PriceCents != 6990 || products[19].Stock != 3 {
		t.Fatalf("last = %#v", products[19])
	}
}

func TestProductsReturnsCopy(t *testing.T) {
	s := store.New()
	products := s.Products()
	products[0].Stock = 0

	fresh := s.Products()
	if fresh[0].Stock != 12 {
		t.Fatalf("stored stock = %d, want 12", fresh[0].Stock)
	}
}

func TestCartLifecycleUsesBackendPrices(t *testing.T) {
	s := store.New()
	cart := s.CreateCart()
	updated, err := s.SetCartItem(cart.ID, "apple-fuji", 2)
	if err != nil {
		t.Fatal(err)
	}
	if updated.TotalCents != 3980 || updated.Items[0].LineTotalCents != 3980 {
		t.Fatalf("cart = %#v", updated)
	}
	empty, err := s.SetCartItem(cart.ID, "apple-fuji", 0)
	if err != nil || len(empty.Items) != 0 {
		t.Fatalf("empty/error = %#v/%v", empty, err)
	}
}

func TestCartErrors(t *testing.T) {
	s := store.New()
	cart := s.CreateCart()
	cases := []struct {
		name, cartID, productID string
		quantity                int
		code                    string
	}{
		{"missing cart", "missing", "apple-fuji", 1, "CART_NOT_FOUND"},
		{"missing product", cart.ID, "missing", 1, "PRODUCT_NOT_FOUND"},
		{"negative", cart.ID, "apple-fuji", -1, "INVALID_QUANTITY"},
		{"above stock", cart.ID, "cherry", 4, "INSUFFICIENT_STOCK"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := s.SetCartItem(tc.cartID, tc.productID, tc.quantity)
			var domainErr *store.DomainError
			if !errors.As(err, &domainErr) || domainErr.Code != tc.code {
				t.Fatalf("error = %#v", err)
			}
		})
	}
}
