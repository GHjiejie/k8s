package store

import (
	"crypto/rand"
	"encoding/hex"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Product struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	CategoryID   string `json:"categoryId"`
	CategoryName string `json:"categoryName"`
	Package      string `json:"package"`
	PriceCents   int    `json:"priceCents"`
	Stock        int    `json:"stock"`
	Illustration string `json:"illustration"`
}

type CartLine struct {
	ProductID      string `json:"productId"`
	Name           string `json:"name"`
	Package        string `json:"package"`
	Illustration   string `json:"illustration"`
	Quantity       int    `json:"quantity"`
	AvailableStock int    `json:"availableStock"`
	UnitPriceCents int    `json:"unitPriceCents"`
	LineTotalCents int    `json:"lineTotalCents"`
}

type CartView struct {
	ID         string     `json:"cartId"`
	Items      []CartLine `json:"items"`
	TotalCents int        `json:"totalCents"`
}

type CheckoutInput struct {
	Recipient     string `json:"recipient"`
	Mobile        string `json:"mobile"`
	Address       string `json:"address"`
	PaymentMethod string `json:"paymentMethod"`
}

type OrderLine struct {
	ProductID      string `json:"productId"`
	Name           string `json:"name"`
	Package        string `json:"package"`
	Quantity       int    `json:"quantity"`
	UnitPriceCents int    `json:"unitPriceCents"`
	LineTotalCents int    `json:"lineTotalCents"`
}

type Order struct {
	OrderNumber   string      `json:"orderNumber"`
	Items         []OrderLine `json:"items"`
	TotalCents    int         `json:"totalCents"`
	Recipient     string      `json:"recipient"`
	Mobile        string      `json:"mobile"`
	Address       string      `json:"address"`
	PaymentMethod string      `json:"paymentMethod"`
	Status        string      `json:"status"`
	CreatedAt     time.Time   `json:"createdAt"`
}

type DomainError struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details,omitempty"`
}

func (e *DomainError) Error() string {
	return e.Message
}

type Store struct {
	mu       sync.RWMutex
	products []Product
	carts    map[string]*cart
	orders   map[string]Order
	now      func() time.Time
}

// Commerce is the persistence boundary used by the HTTP API. The production
// implementation is backed by PostgreSQL; Store remains available as a fast
// in-memory implementation for domain unit tests.
type Commerce interface {
	Ready() error
	Products() ([]Product, error)
	CreateCart() (CartView, error)
	Cart(id string) (CartView, error)
	SetCartItem(cartID, productID string, quantity int) (CartView, error)
	Checkout(cartID string, input CheckoutInput) (Order, error)
}

func (s *Store) Ready() error {
	return nil
}

type cart struct {
	id        string
	items     map[string]int
	updatedAt time.Time
}

func New() *Store {
	return newWithClock(time.Now)
}

func newWithClock(now func() time.Time) *Store {
	return &Store{
		products: []Product{
			{ID: "mango", Name: "芒果", CategoryID: "tropical", CategoryName: "热带水果", Package: "1kg/袋", PriceCents: 2990, Stock: 12, Illustration: "🥭"},
			{ID: "pineapple", Name: "菠萝", CategoryID: "tropical", CategoryName: "热带水果", Package: "1个装", PriceCents: 1690, Stock: 10, Illustration: "🍍"},
			{ID: "banana", Name: "香蕉", CategoryID: "tropical", CategoryName: "热带水果", Package: "1kg/把", PriceCents: 1290, Stock: 18, Illustration: "🍌"},
			{ID: "coconut", Name: "椰青", CategoryID: "tropical", CategoryName: "热带水果", Package: "1个装", PriceCents: 1290, Stock: 8, Illustration: "🥥"},
			{ID: "strawberry", Name: "草莓", CategoryID: "berries", CategoryName: "浆果", Package: "500g/盒", PriceCents: 2990, Stock: 6, Illustration: "🍓"},
			{ID: "blueberry", Name: "蓝莓", CategoryID: "berries", CategoryName: "浆果", Package: "125g/盒", PriceCents: 1880, Stock: 9, Illustration: "🫐"},
			{ID: "raspberry", Name: "树莓", CategoryID: "berries", CategoryName: "浆果", Package: "125g/盒", PriceCents: 2590, Stock: 5, Illustration: "🍇"},
			{ID: "grape", Name: "葡萄", CategoryID: "berries", CategoryName: "浆果", Package: "1kg/盒", PriceCents: 3590, Stock: 11, Illustration: "🍇"},
			{ID: "orange", Name: "橙子", CategoryID: "citrus", CategoryName: "柑橘类", Package: "1kg/袋", PriceCents: 1590, Stock: 16, Illustration: "🍊"},
			{ID: "lemon", Name: "柠檬", CategoryID: "citrus", CategoryName: "柑橘类", Package: "500g/袋", PriceCents: 990, Stock: 14, Illustration: "🍋"},
			{ID: "pomelo", Name: "柚子", CategoryID: "citrus", CategoryName: "柑橘类", Package: "1个装", PriceCents: 1390, Stock: 7, Illustration: "🍈"},
			{ID: "mandarin", Name: "砂糖橘", CategoryID: "citrus", CategoryName: "柑橘类", Package: "1kg/袋", PriceCents: 2290, Stock: 13, Illustration: "🍊"},
			{ID: "apple-fuji", Name: "红富士", CategoryID: "apple-pear", CategoryName: "苹果与梨", Package: "1kg/袋", PriceCents: 1990, Stock: 20, Illustration: "🍎"},
			{ID: "apple-green", Name: "青苹果", CategoryID: "apple-pear", CategoryName: "苹果与梨", Package: "1kg/袋", PriceCents: 2190, Stock: 12, Illustration: "🍏"},
			{ID: "pear-snow", Name: "雪梨", CategoryID: "apple-pear", CategoryName: "苹果与梨", Package: "1kg/袋", PriceCents: 1790, Stock: 15, Illustration: "🍐"},
			{ID: "pear-fragrant", Name: "香梨", CategoryID: "apple-pear", CategoryName: "苹果与梨", Package: "1kg/袋", PriceCents: 2490, Stock: 10, Illustration: "🍐"},
			{ID: "watermelon", Name: "西瓜", CategoryID: "seasonal", CategoryName: "时令精选", Package: "1个装", PriceCents: 3990, Stock: 4, Illustration: "🍉"},
			{ID: "melon", Name: "哈密瓜", CategoryID: "seasonal", CategoryName: "时令精选", Package: "1个装", PriceCents: 3290, Stock: 5, Illustration: "🍈"},
			{ID: "kiwi", Name: "猕猴桃", CategoryID: "seasonal", CategoryName: "时令精选", Package: "6个/盒", PriceCents: 2690, Stock: 8, Illustration: "🥝"},
			{ID: "cherry", Name: "车厘子", CategoryID: "seasonal", CategoryName: "时令精选", Package: "500g/盒", PriceCents: 6990, Stock: 3, Illustration: "🍒"},
		},
		carts:  make(map[string]*cart),
		orders: make(map[string]Order),
		now:    now,
	}
}

func (s *Store) Products() ([]Product, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	products := make([]Product, len(s.products))
	copy(products, s.products)
	return products, nil
}

func (s *Store) CreateCart() (CartView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var id string
	for {
		id = newCartID()
		if _, exists := s.carts[id]; !exists {
			break
		}
	}
	c := &cart{id: id, items: make(map[string]int)}
	s.touchCart(c)
	s.carts[id] = c
	return CartView{ID: id, Items: []CartLine{}}, nil
}

func (s *Store) Cart(id string) (CartView, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	c, ok := s.carts[id]
	if !ok {
		return CartView{}, cartNotFoundError(id)
	}
	return s.cartView(c), nil
}

func (s *Store) SetCartItem(cartID, productID string, quantity int) (CartView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	c, ok := s.carts[cartID]
	if !ok {
		return CartView{}, cartNotFoundError(cartID)
	}
	product, ok := s.product(productID)
	if !ok {
		return CartView{}, &DomainError{
			Code:    "PRODUCT_NOT_FOUND",
			Message: "商品不存在",
			Details: map[string]any{"productId": productID},
		}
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
		delete(c.items, productID)
	} else {
		c.items[productID] = quantity
	}
	s.touchCart(c)
	return s.cartView(c), nil
}

var mobilePattern = regexp.MustCompile(`^1[3-9][0-9]{9}$`)

func (s *Store) Checkout(cartID string, input CheckoutInput) (Order, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	c, ok := s.carts[cartID]
	if !ok {
		return Order{}, &DomainError{Code: "CART_NOT_FOUND", Message: "购物车不存在或已过期"}
	}
	if len(c.items) == 0 {
		return Order{}, &DomainError{Code: "CART_EMPTY", Message: "购物车为空"}
	}

	input.Recipient = strings.TrimSpace(input.Recipient)
	input.Mobile = strings.TrimSpace(input.Mobile)
	input.Address = strings.TrimSpace(input.Address)
	validPayment := input.PaymentMethod == "wechat" || input.PaymentMethod == "alipay" || input.PaymentMethod == "bank_card"
	if input.Recipient == "" || !mobilePattern.MatchString(input.Mobile) || input.Address == "" || !validPayment {
		return Order{}, &DomainError{Code: "INVALID_CHECKOUT", Message: "请填写有效的收货信息和支付方式"}
	}

	orderNumber := newID("order")
	for {
		if _, exists := s.orders[orderNumber]; !exists {
			break
		}
		orderNumber = newID("order")
	}
	order := Order{
		OrderNumber:   orderNumber,
		Items:         []OrderLine{},
		Recipient:     input.Recipient,
		Mobile:        input.Mobile,
		Address:       input.Address,
		PaymentMethod: input.PaymentMethod,
		Status:        "paid",
		CreatedAt:     s.now().UTC(),
	}
	for _, product := range s.products {
		quantity, selected := c.items[product.ID]
		if !selected {
			continue
		}
		if quantity > product.Stock {
			return Order{}, &DomainError{
				Code:    "INSUFFICIENT_STOCK",
				Message: product.Name + "库存不足",
				Details: map[string]any{"productId": product.ID, "available": product.Stock},
			}
		}
		line := OrderLine{
			ProductID:      product.ID,
			Name:           product.Name,
			Package:        product.Package,
			Quantity:       quantity,
			UnitPriceCents: product.PriceCents,
			LineTotalCents: product.PriceCents * quantity,
		}
		order.Items = append(order.Items, line)
		order.TotalCents += line.LineTotalCents
	}
	for productID, quantity := range c.items {
		product, _ := s.productLocked(productID)
		product.Stock -= quantity
	}
	storedOrder := order
	storedOrder.Items = append([]OrderLine(nil), order.Items...)
	s.orders[order.OrderNumber] = storedOrder
	c.items = make(map[string]int)
	s.touchCart(c)
	return order, nil
}

func (s *Store) touchCart(c *cart) {
	updatedAt := s.now().UTC()
	if !updatedAt.After(c.updatedAt) {
		updatedAt = c.updatedAt.Add(time.Nanosecond)
	}
	c.updatedAt = updatedAt
}

func (s *Store) product(id string) (Product, bool) {
	for _, product := range s.products {
		if product.ID == id {
			return product, true
		}
	}
	return Product{}, false
}

func (s *Store) productLocked(id string) (*Product, bool) {
	for i := range s.products {
		if s.products[i].ID == id {
			return &s.products[i], true
		}
	}
	return nil, false
}

func (s *Store) cartView(c *cart) CartView {
	view := CartView{ID: c.id, Items: make([]CartLine, 0, len(c.items))}
	for _, product := range s.products {
		quantity, ok := c.items[product.ID]
		if !ok {
			continue
		}
		lineTotal := product.PriceCents * quantity
		view.Items = append(view.Items, CartLine{
			ProductID:      product.ID,
			Name:           product.Name,
			Package:        product.Package,
			Illustration:   product.Illustration,
			Quantity:       quantity,
			AvailableStock: product.Stock,
			UnitPriceCents: product.PriceCents,
			LineTotalCents: lineTotal,
		})
		view.TotalCents += lineTotal
	}
	return view
}

func cartNotFoundError(id string) *DomainError {
	return &DomainError{
		Code:    "CART_NOT_FOUND",
		Message: "购物车不存在",
		Details: map[string]any{"cartId": id},
	}
}

func newCartID() string {
	return newID("cart")
}

func newID(prefix string) string {
	bytes := make([]byte, 12)
	if _, err := rand.Read(bytes); err != nil {
		panic("generate ID: " + err.Error())
	}
	return prefix + "_" + hex.EncodeToString(bytes)
}
