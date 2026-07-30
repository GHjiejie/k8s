package main

import (
	"fmt"
	"net/http"
)

func main() {
	http.HandleFunc("/test3", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "你好，这是test3")
	})
	http.ListenAndServe(":9091", nil)
}
