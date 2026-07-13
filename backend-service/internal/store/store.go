package store

import (
	"crypto/rand"
	"encoding/hex"
	"sync"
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
}

type cart struct {
	id    string
	items map[string]int
}

func New() *Store {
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
		carts: make(map[string]*cart),
	}
}

func (s *Store) Products() []Product {
	s.mu.RLock()
	defer s.mu.RUnlock()

	products := make([]Product, len(s.products))
	copy(products, s.products)
	return products
}

func (s *Store) CreateCart() CartView {
	s.mu.Lock()
	defer s.mu.Unlock()

	var id string
	for {
		id = newCartID()
		if _, exists := s.carts[id]; !exists {
			break
		}
	}
	s.carts[id] = &cart{id: id, items: make(map[string]int)}
	return CartView{ID: id, Items: []CartLine{}}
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
	return s.cartView(c), nil
}

func (s *Store) product(id string) (Product, bool) {
	for _, product := range s.products {
		if product.ID == id {
			return product, true
		}
	}
	return Product{}, false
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
	bytes := make([]byte, 12)
	if _, err := rand.Read(bytes); err != nil {
		panic("generate cart ID: " + err.Error())
	}
	return "cart_" + hex.EncodeToString(bytes)
}
