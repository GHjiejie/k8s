package store

import "testing"

func TestCheckoutStoresIndependentOrderSnapshot(t *testing.T) {
	s := New()
	cart, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetCartItem(cart.ID, "strawberry", 2); err != nil {
		t.Fatal(err)
	}

	order, err := s.Checkout(cart.ID, CheckoutInput{
		Recipient:     "张三",
		Mobile:        "13800138000",
		Address:       "上海市浦东新区示例路 1 号",
		PaymentMethod: "wechat",
	})
	if err != nil {
		t.Fatal(err)
	}
	order.Items[0].Name = "被篡改"
	order.Items[0].Quantity = 99

	stored := s.orders[order.OrderNumber]
	if stored.Items[0].Name != "草莓" || stored.Items[0].Quantity != 2 {
		t.Fatalf("stored order was mutated through returned order: %#v", stored.Items[0])
	}
}
