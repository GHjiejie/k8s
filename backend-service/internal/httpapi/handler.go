package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"example.com/local-higress/backend-service/internal/store"
)

type handler struct {
	logger *slog.Logger
	store  store.Commerce
}

func NewHandler(logger *slog.Logger, commerce store.Commerce) http.Handler {
	return &handler{logger: logger, store: commerce}
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	defer func() {
		h.logger.Info("request", "method", r.Method, "path", r.URL.Path, "duration", time.Since(started))
	}()

	switch {
	case r.URL.Path == "/healthz" || r.URL.Path == "/readyz":
		h.handleHealth(w, r)
	case r.URL.Path == "/api/products":
		h.handleProducts(w, r)
	case r.URL.Path == "/api/carts":
		h.handleCreateCart(w, r)
	case r.URL.Path == "/api/cart":
		h.handleGetCart(w, r)
	case r.URL.Path == "/api/cart/checkout":
		h.handleCheckout(w, r)
	case strings.HasPrefix(r.URL.Path, "/api/cart/items/"):
		h.handleCartItem(w, r, strings.TrimPrefix(r.URL.Path, "/api/cart/items/"))
	default:
		writeJSON(w, http.StatusNotFound, store.DomainError{Code: "NOT_FOUND", Message: "请求路径不存在"})
	}
}

func (h *handler) handleHealth(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	if r.URL.Path == "/readyz" {
		if err := h.store.Ready(); err != nil {
			h.logger.Error("readiness check failed", "error", err)
			writeJSON(w, http.StatusServiceUnavailable, store.DomainError{Code: "DATABASE_UNAVAILABLE", Message: "数据库暂时不可用"})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *handler) handleProducts(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}
	products, err := h.store.Products()
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, products)
}

func (h *handler) handleCreateCart(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}
	cart, err := h.store.CreateCart()
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, cart)
}

func (h *handler) handleGetCart(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodGet) {
		return
	}

	cart, err := h.store.Cart(r.Header.Get("X-Cart-ID"))
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, cart)
}

func (h *handler) handleCartItem(w http.ResponseWriter, r *http.Request, productID string) {
	if productID == "" {
		h.writeError(w, r, &store.DomainError{
			Code:    "PRODUCT_NOT_FOUND",
			Message: "商品不存在",
			Details: map[string]any{"productId": productID},
		})
		return
	}
	if strings.Contains(productID, "/") {
		writeJSON(w, http.StatusNotFound, store.DomainError{Code: "NOT_FOUND", Message: "请求路径不存在"})
		return
	}
	if !allowMethod(w, r, http.MethodPut) {
		return
	}

	var input struct {
		Quantity *int `json:"quantity"`
	}
	if err := decodeJSON(w, r, &input); err != nil || input.Quantity == nil {
		writeJSON(w, http.StatusBadRequest, store.DomainError{Code: "INVALID_QUANTITY", Message: "请提供有效的商品数量"})
		return
	}

	cart, err := h.store.SetCartItem(r.Header.Get("X-Cart-ID"), productID, *input.Quantity)
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, cart)
}

func (h *handler) handleCheckout(w http.ResponseWriter, r *http.Request) {
	if !allowMethod(w, r, http.MethodPost) {
		return
	}

	var input store.CheckoutInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeJSON(w, http.StatusBadRequest, store.DomainError{Code: "INVALID_CHECKOUT", Message: "请提供有效的结算信息"})
		return
	}
	order, err := h.store.Checkout(r.Header.Get("X-Cart-ID"), input)
	if err != nil {
		h.writeError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, order)
}

func (h *handler) writeError(w http.ResponseWriter, r *http.Request, err error) {
	var domainErr *store.DomainError
	if errors.As(err, &domainErr) {
		status := http.StatusBadRequest
		switch domainErr.Code {
		case "CART_NOT_FOUND", "PRODUCT_NOT_FOUND":
			status = http.StatusNotFound
		case "INSUFFICIENT_STOCK":
			status = http.StatusConflict
		}
		writeJSON(w, status, domainErr)
		return
	}

	h.logger.Error("request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	writeJSON(w, http.StatusInternalServerError, store.DomainError{Code: "INTERNAL_ERROR", Message: "服务暂时不可用"})
}

func allowMethod(w http.ResponseWriter, r *http.Request, method string) bool {
	if r.Method == method {
		return true
	}
	w.Header().Set("Allow", method)
	writeJSON(w, http.StatusMethodNotAllowed, store.DomainError{Code: "METHOD_NOT_ALLOWED", Message: "请求方法不支持"})
	return false
}

func decodeJSON(w http.ResponseWriter, r *http.Request, value any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return err
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		if err != nil {
			return err
		}
		return errors.New("request body must contain exactly one JSON value")
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
