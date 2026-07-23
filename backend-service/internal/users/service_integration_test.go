package users

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	userv1 "example.com/local-higress/backend-service/gen/user/v1"
	"example.com/local-higress/backend-service/internal/store"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

func TestUserLifecycle(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}

	database, err := store.OpenPostgres(context.Background(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()

	service := NewService(database.Database())
	email := fmt.Sprintf("user-%d@example.com", time.Now().UnixNano())
	password := "initial-password"

	registered, err := service.Register(context.Background(), &userv1.RegisterRequest{
		Email:       email,
		Password:    password,
		DisplayName: "测试用户",
	})
	if err != nil {
		t.Fatal(err)
	}
	if registered.GetUser().GetEmail() != email || registered.GetSessionToken() == "" {
		t.Fatalf("register response = %#v", registered)
	}

	_, err = service.Register(context.Background(), &userv1.RegisterRequest{
		Email:       email,
		Password:    password,
		DisplayName: "重复用户",
	})
	if status.Code(err) != codes.AlreadyExists {
		t.Fatalf("duplicate register error = %v", err)
	}

	_, err = service.Login(context.Background(), &userv1.LoginRequest{Email: email, Password: "wrong-password"})
	if status.Code(err) != codes.Unauthenticated {
		t.Fatalf("wrong password error = %v", err)
	}

	loggedIn, err := service.Login(context.Background(), &userv1.LoginRequest{Email: email, Password: password})
	if err != nil {
		t.Fatal(err)
	}
	authContext := metadata.NewIncomingContext(
		context.Background(),
		metadata.Pairs("authorization", "Bearer "+loggedIn.GetSessionToken()),
	)

	current, err := service.GetCurrentUser(authContext, &userv1.GetCurrentUserRequest{})
	if err != nil || current.GetUser().GetDisplayName() != "测试用户" {
		t.Fatalf("current user/error = %#v/%v", current, err)
	}

	newDisplayName := "更新后的用户"
	currentPassword := password
	newPassword := "updated-password"
	updated, err := service.UpdateUser(authContext, &userv1.UpdateUserRequest{
		DisplayName:     &newDisplayName,
		CurrentPassword: &currentPassword,
		NewPassword:     &newPassword,
	})
	if err != nil || updated.GetUser().GetDisplayName() != newDisplayName {
		t.Fatalf("updated user/error = %#v/%v", updated, err)
	}

	loggedInAgain, err := service.Login(context.Background(), &userv1.LoginRequest{Email: email, Password: newPassword})
	if err != nil {
		t.Fatal(err)
	}
	deleteContext := metadata.NewIncomingContext(
		context.Background(),
		metadata.Pairs("authorization", "Bearer "+loggedInAgain.GetSessionToken()),
	)
	if _, err := service.DeleteUser(deleteContext, &userv1.DeleteUserRequest{}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.GetCurrentUser(deleteContext, &userv1.GetCurrentUserRequest{}); status.Code(err) != codes.Unauthenticated {
		t.Fatalf("deleted user authentication error = %v", err)
	}
}
