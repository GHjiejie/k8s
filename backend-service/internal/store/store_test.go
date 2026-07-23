package store_test

import (
	"errors"
	"strings"
	"testing"

	"example.com/local-higress/backend-service/internal/store"
)

var validCheckoutInput = store.CheckoutInput{
	Recipient:     "张三",
	Mobile:        "13800138000",
	Address:       "上海市浦东新区示例路 1 号",
	PaymentMethod: "wechat",
}

func TestCatalogHasApprovedProducts(t *testing.T) {
	s := store.New()
	products, err := s.Products()
	if err != nil {
		t.Fatal(err)
	}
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
	products, err := s.Products()
	if err != nil {
		t.Fatal(err)
	}
	products[0].Stock = 0

	fresh, err := s.Products()
	if err != nil {
		t.Fatal(err)
	}
	if fresh[0].Stock != 12 {
		t.Fatalf("stored stock = %d, want 12", fresh[0].Stock)
	}
}

func TestCartLifecycleUsesBackendPrices(t *testing.T) {
	s := store.New()
	cart, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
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
	cart, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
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

func TestCheckoutCreatesPaidOrderAndUpdatesCartAndStock(t *testing.T) {
	s := store.New()
	cart, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetCartItem(cart.ID, "strawberry", 2); err != nil {
		t.Fatal(err)
	}

	order, err := s.Checkout(cart.ID, validCheckoutInput)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(order.OrderNumber, "order_") {
		t.Fatalf("order number = %q", order.OrderNumber)
	}
	if order.Status != "paid" || order.TotalCents != 5980 || order.CreatedAt.IsZero() {
		t.Fatalf("order = %#v", order)
	}
	if len(order.Items) != 1 {
		t.Fatalf("items = %#v", order.Items)
	}
	line := order.Items[0]
	if line.ProductID != "strawberry" || line.Name != "草莓" || line.Package != "500g/盒" ||
		line.Quantity != 2 || line.UnitPriceCents != 2990 || line.LineTotalCents != 5980 {
		t.Fatalf("line = %#v", line)
	}

	freshCart, err := s.Cart(cart.ID)
	if err != nil {
		t.Fatalf("cart after checkout: %v", err)
	}
	if len(freshCart.Items) != 0 || freshCart.TotalCents != 0 {
		t.Fatalf("cart after checkout = %#v", freshCart)
	}
	products, err := s.Products()
	if err != nil {
		t.Fatal(err)
	}
	for _, product := range products {
		if product.ID == "strawberry" && product.Stock != 4 {
			t.Fatalf("strawberry stock = %d, want 4", product.Stock)
		}
	}
}

func TestCheckoutRejectsInvalidInputWithoutMutation(t *testing.T) {
	tests := []struct {
		name   string
		mutate func(*store.CheckoutInput)
	}{
		{"mobile", func(input *store.CheckoutInput) { input.Mobile = "123" }},
		{"payment", func(input *store.CheckoutInput) { input.PaymentMethod = "cash" }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s := store.New()
			cart, err := s.CreateCart()
			if err != nil {
				t.Fatal(err)
			}
			if _, err := s.SetCartItem(cart.ID, "strawberry", 2); err != nil {
				t.Fatal(err)
			}
			input := validCheckoutInput
			tt.mutate(&input)

			_, err = s.Checkout(cart.ID, input)
			var domainErr *store.DomainError
			if !errors.As(err, &domainErr) || domainErr.Code != "INVALID_CHECKOUT" {
				t.Fatalf("error = %#v", err)
			}
			freshCart, cartErr := s.Cart(cart.ID)
			if cartErr != nil || len(freshCart.Items) != 1 || freshCart.Items[0].Quantity != 2 {
				t.Fatalf("cart/error after rejection = %#v/%v", freshCart, cartErr)
			}
			products, err := s.Products()
			if err != nil {
				t.Fatal(err)
			}
			for _, product := range products {
				if product.ID == "strawberry" && product.Stock != 6 {
					t.Fatalf("strawberry stock = %d, want 6", product.Stock)
				}
			}
		})
	}
}

func TestCheckoutRejectsEmptyCart(t *testing.T) {
	s := store.New()
	cart, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}

	_, err = s.Checkout(cart.ID, validCheckoutInput)
	var domainErr *store.DomainError
	if !errors.As(err, &domainErr) || domainErr.Code != "CART_EMPTY" {
		t.Fatalf("error = %#v", err)
	}
}

func TestCheckoutInsufficientStockDoesNotPartiallyDeduct(t *testing.T) {
	s := store.New()
	staleCart, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetCartItem(staleCart.ID, "mango", 1); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetCartItem(staleCart.ID, "cherry", 3); err != nil {
		t.Fatal(err)
	}
	drainingCart, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetCartItem(drainingCart.ID, "cherry", 3); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Checkout(drainingCart.ID, validCheckoutInput); err != nil {
		t.Fatal(err)
	}

	_, err = s.Checkout(staleCart.ID, validCheckoutInput)
	var domainErr *store.DomainError
	if !errors.As(err, &domainErr) || domainErr.Code != "INSUFFICIENT_STOCK" {
		t.Fatalf("error = %#v", err)
	}
	stocks := make(map[string]int)
	products, err := s.Products()
	if err != nil {
		t.Fatal(err)
	}
	for _, product := range products {
		stocks[product.ID] = product.Stock
	}
	if stocks["mango"] != 12 || stocks["cherry"] != 0 {
		t.Fatalf("stocks after rejected checkout = %#v", stocks)
	}
	retained, cartErr := s.Cart(staleCart.ID)
	if cartErr != nil {
		t.Fatal(cartErr)
	}
	if len(retained.Items) != 2 || retained.Items[0].ProductID != "mango" || retained.Items[0].Quantity != 1 ||
		retained.Items[1].ProductID != "cherry" || retained.Items[1].Quantity != 3 {
		t.Fatalf("losing cart = %#v", retained)
	}
}

func TestConcurrentCheckoutDoesNotOversell(t *testing.T) {
	s := store.New()
	first, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
	for _, cartID := range []string{first.ID, second.ID} {
		if _, err := s.SetCartItem(cartID, "cherry", 3); err != nil {
			t.Fatal(err)
		}
	}

	type checkoutResult struct {
		cartID string
		err    error
	}
	start := make(chan struct{})
	results := make(chan checkoutResult, 2)
	for _, cartID := range []string{first.ID, second.ID} {
		go func(id string) {
			<-start
			_, err := s.Checkout(id, validCheckoutInput)
			results <- checkoutResult{cartID: id, err: err}
		}(cartID)
	}
	close(start)

	successes := 0
	insufficientStock := 0
	loserID := ""
	for range 2 {
		result := <-results
		if result.err == nil {
			successes++
			continue
		}
		var domainErr *store.DomainError
		if errors.As(result.err, &domainErr) && domainErr.Code == "INSUFFICIENT_STOCK" {
			insufficientStock++
			loserID = result.cartID
			continue
		}
		t.Fatalf("unexpected error = %#v", result.err)
	}
	if successes != 1 || insufficientStock != 1 {
		t.Fatalf("successes = %d, insufficient stock = %d", successes, insufficientStock)
	}
	products, err := s.Products()
	if err != nil {
		t.Fatal(err)
	}
	for _, product := range products {
		if product.ID == "cherry" && product.Stock != 0 {
			t.Fatalf("cherry stock = %d, want 0", product.Stock)
		}
	}
	losingCart, err := s.Cart(loserID)
	if err != nil || len(losingCart.Items) != 1 || losingCart.Items[0].ProductID != "cherry" || losingCart.Items[0].Quantity != 3 {
		t.Fatalf("losing cart/error = %#v/%v", losingCart, err)
	}
}
