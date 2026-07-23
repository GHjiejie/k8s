package store

import (
	"testing"
	"time"
)

func TestCartUpdatedAtStartsNonZeroAndAdvancesOnEverySuccessfulMutation(t *testing.T) {
	times := []time.Time{
		time.Date(2026, time.July, 16, 8, 0, 0, 0, time.UTC),
		time.Date(2026, time.July, 16, 8, 0, 1, 0, time.UTC),
		time.Date(2026, time.July, 16, 8, 0, 2, 0, time.UTC),
		time.Date(2026, time.July, 16, 8, 0, 3, 0, time.UTC),
		time.Date(2026, time.July, 16, 8, 0, 4, 0, time.UTC),
	}
	next := 0
	s := newWithClock(func() time.Time {
		value := times[next]
		next++
		return value
	})

	created, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
	c := s.carts[created.ID]
	if c.updatedAt.IsZero() {
		t.Fatal("created cart updatedAt is zero")
	}
	assertCartTimestamp := func(want time.Time) {
		t.Helper()
		if !c.updatedAt.Equal(want) {
			t.Fatalf("updatedAt = %s, want %s", c.updatedAt, want)
		}
	}
	assertCartTimestamp(times[0])

	if _, err := s.SetCartItem(created.ID, "mango", 1); err != nil {
		t.Fatal(err)
	}
	assertCartTimestamp(times[1])

	if _, err := s.SetCartItem(created.ID, "mango", 2); err != nil {
		t.Fatal(err)
	}
	assertCartTimestamp(times[2])

	if _, err := s.SetCartItem(created.ID, "mango", 0); err != nil {
		t.Fatal(err)
	}
	assertCartTimestamp(times[3])

	if _, err := s.SetCartItem(created.ID, "mango", 0); err != nil {
		t.Fatal(err)
	}
	assertCartTimestamp(times[4])
}

func TestCartUpdatedAtAdvancesOnCheckout(t *testing.T) {
	times := []time.Time{
		time.Date(2026, time.July, 16, 8, 0, 0, 0, time.UTC),
		time.Date(2026, time.July, 16, 8, 0, 1, 0, time.UTC),
		time.Date(2026, time.July, 16, 8, 0, 2, 0, time.UTC),
		time.Date(2026, time.July, 16, 8, 0, 3, 0, time.UTC),
	}
	next := 0
	s := newWithClock(func() time.Time {
		value := times[next]
		next++
		return value
	})
	created, err := s.CreateCart()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetCartItem(created.ID, "mango", 1); err != nil {
		t.Fatal(err)
	}
	beforeCheckout := s.carts[created.ID].updatedAt

	if _, err := s.Checkout(created.ID, CheckoutInput{
		Recipient: "张三", Mobile: "13800138000", Address: "上海", PaymentMethod: "wechat",
	}); err != nil {
		t.Fatal(err)
	}
	if got := s.carts[created.ID].updatedAt; !got.Equal(times[3]) || !got.After(beforeCheckout) {
		t.Fatalf("updatedAt after checkout = %s, want %s after %s", got, times[3], beforeCheckout)
	}
}
