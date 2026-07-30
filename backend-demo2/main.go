package main

import (
	"fmt"
	"net/http"
)

func main() {
	http.HandleFunc("/test2", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "你好，这是test2")
	})
	http.ListenAndServe(":909", nil)
}
