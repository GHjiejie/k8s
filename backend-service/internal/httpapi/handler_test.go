package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"example.com/local-higress/backend-service/internal/httpapi"
	"example.com/local-higress/backend-service/internal/store"
)

func newServer() http.Handler {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	return httpapi.NewHandler(logger, store.New())
}

func serve(t *testing.T, handler http.Handler, method, path, cartID string, body any) *httptest.ResponseRecorder {
	t.Helper()

	var reader io.Reader
	switch value := body.(type) {
	case nil:
	case string:
		reader = strings.NewReader(value)
	default:
		encoded, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		reader = bytes.NewReader(encoded)
	}

	req := httptest.NewRequest(method, path, reader)
	if cartID != "" {
		req.Header.Set("X-Cart-ID", cartID)
	}
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	return res
}

func decodeBody[T any](t *testing.T, res *httptest.ResponseRecorder) T {
	t.Helper()
	var body T
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	return body
}

func requireStatus(t *testing.T, res *httptest.ResponseRecorder, want int) {
	t.Helper()
	if res.Code != want {
		t.Fatalf("status = %d, want %d; body = %s", res.Code, want, res.Body.String())
	}
}

func TestFruitStoreAPIWorkflow(t *testing.T) {
	handler := newServer()

	productsResponse := serve(t, handler, http.MethodGet, "/api/products", "", nil)
	requireStatus(t, productsResponse, http.StatusOK)
	products := decodeBody[[]store.Product](t, productsResponse)
	if len(products) != 20 {
		t.Fatalf("product count = %d, want 20", len(products))
	}

	createResponse := serve(t, handler, http.MethodPost, "/api/carts", "", nil)
	requireStatus(t, createResponse, http.StatusCreated)
	created := decodeBody[store.CartView](t, createResponse)
	if created.ID == "" || len(created.Items) != 0 || created.TotalCents != 0 {
		t.Fatalf("created cart = %#v", created)
	}

	getResponse := serve(t, handler, http.MethodGet, "/api/cart", created.ID, nil)
	requireStatus(t, getResponse, http.StatusOK)
	got := decodeBody[store.CartView](t, getResponse)
	if got.ID != created.ID || len(got.Items) != 0 {
		t.Fatalf("cart = %#v", got)
	}

	updateResponse := serve(t, handler, http.MethodPut, "/api/cart/items/apple-fuji", created.ID, map[string]int{"quantity": 2})
	requireStatus(t, updateResponse, http.StatusOK)
	updated := decodeBody[store.CartView](t, updateResponse)
	if updated.TotalCents != 3980 || len(updated.Items) != 1 || updated.Items[0].Quantity != 2 {
		t.Fatalf("updated cart = %#v", updated)
	}

	checkoutResponse := serve(t, handler, http.MethodPost, "/api/cart/checkout", created.ID, store.CheckoutInput{
		Recipient:     "张三",
		Mobile:        "13800138000",
		Address:       "上海市浦东新区示例路 1 号",
		PaymentMethod: "wechat",
	})
	requireStatus(t, checkoutResponse, http.StatusCreated)
	order := decodeBody[store.Order](t, checkoutResponse)
	if order.Status != "paid" || order.TotalCents != 3980 || len(order.Items) != 1 {
		t.Fatalf("order = %#v", order)
	}
}

func TestFruitStoreAPIErrors(t *testing.T) {
	tests := []struct {
		name       string
		method     string
		path       string
		cartID     string
		body       any
		wantStatus int
		wantCode   string
	}{
		{
			name:       "unknown cart",
			method:     http.MethodGet,
			path:       "/api/cart",
			cartID:     "cart_unknown",
			wantStatus: http.StatusNotFound,
			wantCode:   "CART_NOT_FOUND",
		},
		{
			name:       "malformed item body",
			method:     http.MethodPut,
			path:       "/api/cart/items/apple-fuji",
			cartID:     "cart_unknown",
			body:       "{",
			wantStatus: http.StatusBadRequest,
			wantCode:   "INVALID_QUANTITY",
		},
		{
			name:       "missing item body",
			method:     http.MethodPut,
			path:       "/api/cart/items/apple-fuji",
			cartID:     "cart_unknown",
			wantStatus: http.StatusBadRequest,
			wantCode:   "INVALID_QUANTITY",
		},
		{
			name:       "unknown item field",
			method:     http.MethodPut,
			path:       "/api/cart/items/apple-fuji",
			cartID:     "cart_unknown",
			body:       map[string]int{"quantity": 1, "priceCents": 1},
			wantStatus: http.StatusBadRequest,
			wantCode:   "INVALID_QUANTITY",
		},
		{
			name:       "malformed checkout body",
			method:     http.MethodPost,
			path:       "/api/cart/checkout",
			cartID:     "cart_unknown",
			body:       "{",
			wantStatus: http.StatusBadRequest,
			wantCode:   "INVALID_CHECKOUT",
		},
		{
			name:       "unknown checkout field",
			method:     http.MethodPost,
			path:       "/api/cart/checkout",
			cartID:     "cart_unknown",
			body:       map[string]string{"recipient": "张三", "unknown": "field"},
			wantStatus: http.StatusBadRequest,
			wantCode:   "INVALID_CHECKOUT",
		},
		{
			name:       "unknown route",
			method:     http.MethodGet,
			path:       "/missing",
			wantStatus: http.StatusNotFound,
			wantCode:   "NOT_FOUND",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res := serve(t, newServer(), tt.method, tt.path, tt.cartID, tt.body)
			requireStatus(t, res, tt.wantStatus)
			if contentType := res.Header().Get("Content-Type"); contentType != "application/json" {
				t.Fatalf("Content-Type = %q, want application/json", contentType)
			}
			domainErr := decodeBody[store.DomainError](t, res)
			if domainErr.Code != tt.wantCode || domainErr.Message == "" {
				t.Fatalf("error = %#v, want code %q and a message", domainErr, tt.wantCode)
			}
		})
	}
}

func TestFruitStoreAPIDomainStatusMapping(t *testing.T) {
	handler := newServer()
	createdResponse := serve(t, handler, http.MethodPost, "/api/carts", "", nil)
	requireStatus(t, createdResponse, http.StatusCreated)
	created := decodeBody[store.CartView](t, createdResponse)

	tests := []struct {
		name       string
		productID  string
		quantity   int
		wantStatus int
		wantCode   string
	}{
		{"product not found", "missing", 1, http.StatusNotFound, "PRODUCT_NOT_FOUND"},
		{"insufficient stock", "cherry", 4, http.StatusConflict, "INSUFFICIENT_STOCK"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res := serve(t, handler, http.MethodPut, "/api/cart/items/"+tt.productID, created.ID, map[string]int{"quantity": tt.quantity})
			requireStatus(t, res, tt.wantStatus)
			domainErr := decodeBody[store.DomainError](t, res)
			if domainErr.Code != tt.wantCode {
				t.Fatalf("error = %#v, want code %q", domainErr, tt.wantCode)
			}
		})
	}
}

func TestCartItemRequestBoundaries(t *testing.T) {
	tests := []struct {
		name       string
		path       string
		body       string
		wantStatus int
		wantCode   string
	}{
		{
			name:       "empty product ID",
			path:       "/api/cart/items/",
			body:       `{"quantity":1}`,
			wantStatus: http.StatusNotFound,
			wantCode:   "PRODUCT_NOT_FOUND",
		},
		{
			name:       "nested product path",
			path:       "/api/cart/items/apple-fuji/extra",
			body:       `{"quantity":1}`,
			wantStatus: http.StatusNotFound,
			wantCode:   "NOT_FOUND",
		},
		{
			name:       "body exceeds one MiB",
			path:       "/api/cart/items/apple-fuji",
			body:       `{"quantity":` + strings.Repeat(" ", 1<<20) + `1}`,
			wantStatus: http.StatusBadRequest,
			wantCode:   "INVALID_QUANTITY",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res := serve(t, newServer(), http.MethodPut, tt.path, "cart_unknown", tt.body)
			requireStatus(t, res, tt.wantStatus)
			domainErr := decodeBody[store.DomainError](t, res)
			if domainErr.Code != tt.wantCode {
				t.Fatalf("error = %#v, want code %q", domainErr, tt.wantCode)
			}
		})
	}
}

func TestMethodNotAllowed(t *testing.T) {
	tests := []struct {
		name, method, path, allow string
	}{
		{"products", http.MethodPost, "/api/products", http.MethodGet},
		{"create cart", http.MethodGet, "/api/carts", http.MethodPost},
		{"get cart", http.MethodPost, "/api/cart", http.MethodGet},
		{"update item", http.MethodPost, "/api/cart/items/apple-fuji", http.MethodPut},
		{"checkout", http.MethodGet, "/api/cart/checkout", http.MethodPost},
		{"health", http.MethodPost, "/healthz", http.MethodGet},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			res := serve(t, newServer(), tt.method, tt.path, "cart_unknown", nil)
			requireStatus(t, res, http.StatusMethodNotAllowed)
			if allow := res.Header().Get("Allow"); allow != tt.allow {
				t.Fatalf("Allow = %q, want %q", allow, tt.allow)
			}
			domainErr := decodeBody[store.DomainError](t, res)
			if domainErr.Code != "METHOD_NOT_ALLOWED" || domainErr.Message == "" {
				t.Fatalf("error = %#v", domainErr)
			}
		})
	}
}

func TestHealthEndpoints(t *testing.T) {
	for _, path := range []string{"/healthz", "/readyz"} {
		t.Run(path, func(t *testing.T) {
			res := serve(t, newServer(), http.MethodGet, path, "", nil)
			if res.Code != http.StatusOK || res.Body.String() != "{\"status\":\"ok\"}\n" {
				t.Fatalf("status/body = %d %q", res.Code, res.Body.String())
			}
		})
	}
}
