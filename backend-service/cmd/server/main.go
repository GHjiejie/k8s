package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	userv1 "example.com/local-higress/backend-service/gen/user/v1"
	"example.com/local-higress/backend-service/internal/httpapi"
	"example.com/local-higress/backend-service/internal/store"
	"example.com/local-higress/backend-service/internal/users"
	"github.com/grpc-ecosystem/grpc-gateway/v2/runtime"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	databaseContext, cancelDatabase := context.WithTimeout(context.Background(), 15*time.Second)
	commerce, err := store.OpenPostgres(databaseContext, os.Getenv("DATABASE_URL"))
	cancelDatabase()
	if err != nil {
		logger.Error("database initialization failed", "error", err)
		os.Exit(1)
	}
	defer commerce.Close()

	grpcAddress := "127.0.0.1:9091"
	grpcListener, err := net.Listen("tcp", grpcAddress)
	if err != nil {
		logger.Error("gRPC listener failed", "error", err)
		os.Exit(1)
	}
	userService := users.NewService(commerce.Database())
	grpcServer := grpc.NewServer()
	userv1.RegisterUserServiceServer(grpcServer, userService)
	go func() {
		logger.Info("gRPC server started", "address", grpcAddress)
		if err := grpcServer.Serve(grpcListener); err != nil {
			logger.Error("gRPC server failed", "error", err)
		}
	}()

	gateway := runtime.NewServeMux(runtime.WithIncomingHeaderMatcher(func(key string) (string, bool) {
		if strings.EqualFold(key, "Authorization") {
			return "authorization", true
		}
		return runtime.DefaultHeaderMatcher(key)
	}))
	if err := userv1.RegisterUserServiceHandlerFromEndpoint(
		context.Background(),
		gateway,
		grpcAddress,
		[]grpc.DialOption{grpc.WithTransportCredentials(insecure.NewCredentials())},
	); err != nil {
		logger.Error("user gateway initialization failed", "error", err)
		os.Exit(1)
	}
	commerceHandler := httpapi.NewHandler(logger, commerce)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/users/") {
			gateway.ServeHTTP(w, r)
			return
		}
		commerceHandler.ServeHTTP(w, r)
	})

	server := &http.Server{
		Addr:              ":9090",
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		logger.Info("server started", "address", server.Addr)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("server failed", "error", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Error("graceful shutdown failed", "error", err)
		os.Exit(1)
	}
	grpcServer.GracefulStop()
	logger.Info("server stopped")
}
