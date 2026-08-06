package main

import (
	"fmt"
	"log"
	"net/http"
	"time"
)

func main() {
	readyAt := time.Now().Add(30 * time.Second)

	http.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "healthy")
	})

	http.HandleFunc("/ready", func(w http.ResponseWriter, r *http.Request) {
		if time.Now().Before(readyAt) {
			http.Error(w, "not ready", http.StatusServiceUnavailable)
			return
		}
		fmt.Fprintf(w, "ready")
	})

	log.Fatal(http.ListenAndServe(":9000", nil))
}
