package users

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/mail"
	"strings"
	"time"

	userv1 "example.com/local-higress/backend-service/gen/user/v1"
	"github.com/jackc/pgx/v5/pgconn"
	"golang.org/x/crypto/bcrypt"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

const sessionLifetime = 30 * 24 * time.Hour

type Service struct {
	userv1.UnimplementedUserServiceServer
	db  *sql.DB
	now func() time.Time
}

type userRecord struct {
	ID           string
	Email        string
	DisplayName  string
	PasswordHash string
	CreatedAt    time.Time
	UpdatedAt    time.Time
}

func NewService(db *sql.DB) *Service {
	return &Service{db: db, now: time.Now}
}

func (s *Service) Register(ctx context.Context, req *userv1.RegisterRequest) (*userv1.RegisterResponse, error) {
	email, displayName, err := validateProfile(req.GetEmail(), req.GetDisplayName())
	if err != nil {
		return nil, err
	}
	if err := validatePassword(req.GetPassword()); err != nil {
		return nil, err
	}

	passwordHash, err := bcrypt.GenerateFromPassword([]byte(req.GetPassword()), bcrypt.DefaultCost)
	if err != nil {
		return nil, status.Error(codes.Internal, "密码处理失败")
	}
	now := s.now().UTC()
	user := userRecord{
		ID:           newID("user"),
		Email:        email,
		DisplayName:  displayName,
		PasswordHash: string(passwordHash),
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	token, tokenHash, err := newSessionToken()
	if err != nil {
		return nil, status.Error(codes.Internal, "会话创建失败")
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, status.Error(codes.Internal, "数据库暂时不可用")
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO users (id, email, display_name, password_hash, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6)`,
		user.ID, user.Email, user.DisplayName, user.PasswordHash, user.CreatedAt, user.UpdatedAt)
	if isUniqueViolation(err) {
		return nil, status.Error(codes.AlreadyExists, "该邮箱已注册")
	}
	if err != nil {
		return nil, status.Error(codes.Internal, "用户创建失败")
	}
	if err := insertSession(ctx, tx, user.ID, tokenHash, now); err != nil {
		return nil, status.Error(codes.Internal, "会话创建失败")
	}
	if err := tx.Commit(); err != nil {
		return nil, status.Error(codes.Internal, "用户创建失败")
	}
	return &userv1.RegisterResponse{User: toProto(user), SessionToken: token}, nil
}

func (s *Service) Login(ctx context.Context, req *userv1.LoginRequest) (*userv1.LoginResponse, error) {
	email := normalizeEmail(req.GetEmail())
	if email == "" || req.GetPassword() == "" {
		return nil, status.Error(codes.InvalidArgument, "请输入邮箱和密码")
	}

	user, err := s.userByEmail(ctx, email)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(req.GetPassword())) != nil) {
		return nil, status.Error(codes.Unauthenticated, "邮箱或密码错误")
	}
	if err != nil {
		return nil, status.Error(codes.Internal, "数据库暂时不可用")
	}

	token, tokenHash, err := newSessionToken()
	if err != nil {
		return nil, status.Error(codes.Internal, "会话创建失败")
	}
	if _, err := s.db.ExecContext(ctx, `DELETE FROM user_sessions WHERE expires_at <= $1`, s.now().UTC()); err != nil {
		return nil, status.Error(codes.Internal, "会话创建失败")
	}
	if err := insertSession(ctx, s.db, user.ID, tokenHash, s.now().UTC()); err != nil {
		return nil, status.Error(codes.Internal, "会话创建失败")
	}
	return &userv1.LoginResponse{User: toProto(user), SessionToken: token}, nil
}

func (s *Service) GetCurrentUser(ctx context.Context, _ *userv1.GetCurrentUserRequest) (*userv1.GetCurrentUserResponse, error) {
	user, err := s.authenticatedUser(ctx)
	if err != nil {
		return nil, err
	}
	return &userv1.GetCurrentUserResponse{User: toProto(user)}, nil
}

func (s *Service) UpdateUser(ctx context.Context, req *userv1.UpdateUserRequest) (*userv1.UpdateUserResponse, error) {
	user, err := s.authenticatedUser(ctx)
	if err != nil {
		return nil, err
	}

	if req.Email != nil {
		user.Email = normalizeEmail(req.GetEmail())
		if !validEmail(user.Email) {
			return nil, status.Error(codes.InvalidArgument, "请输入有效的邮箱")
		}
	}
	if req.DisplayName != nil {
		user.DisplayName = strings.TrimSpace(req.GetDisplayName())
		if user.DisplayName == "" || len([]rune(user.DisplayName)) > 80 {
			return nil, status.Error(codes.InvalidArgument, "昵称长度必须为 1 到 80 个字符")
		}
	}
	if req.NewPassword != nil {
		if err := validatePassword(req.GetNewPassword()); err != nil {
			return nil, err
		}
		if req.CurrentPassword == nil || bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(req.GetCurrentPassword())) != nil {
			return nil, status.Error(codes.Unauthenticated, "当前密码错误")
		}
		passwordHash, err := bcrypt.GenerateFromPassword([]byte(req.GetNewPassword()), bcrypt.DefaultCost)
		if err != nil {
			return nil, status.Error(codes.Internal, "密码处理失败")
		}
		user.PasswordHash = string(passwordHash)
	}
	user.UpdatedAt = s.now().UTC()

	_, err = s.db.ExecContext(ctx, `
		UPDATE users
		SET email = $2, display_name = $3, password_hash = $4, updated_at = $5
		WHERE id = $1`,
		user.ID, user.Email, user.DisplayName, user.PasswordHash, user.UpdatedAt)
	if isUniqueViolation(err) {
		return nil, status.Error(codes.AlreadyExists, "该邮箱已被使用")
	}
	if err != nil {
		return nil, status.Error(codes.Internal, "用户资料更新失败")
	}
	return &userv1.UpdateUserResponse{User: toProto(user)}, nil
}

func (s *Service) DeleteUser(ctx context.Context, _ *userv1.DeleteUserRequest) (*userv1.DeleteUserResponse, error) {
	user, err := s.authenticatedUser(ctx)
	if err != nil {
		return nil, err
	}
	result, err := s.db.ExecContext(ctx, `DELETE FROM users WHERE id = $1`, user.ID)
	if err != nil {
		return nil, status.Error(codes.Internal, "账号删除失败")
	}
	affected, err := result.RowsAffected()
	if err != nil || affected != 1 {
		return nil, status.Error(codes.NotFound, "用户不存在")
	}
	return &userv1.DeleteUserResponse{}, nil
}

func (s *Service) authenticatedUser(ctx context.Context) (userRecord, error) {
	authorization := authorizationFromMetadata(ctx)
	const prefix = "Bearer "
	if !strings.HasPrefix(authorization, prefix) {
		return userRecord{}, status.Error(codes.Unauthenticated, "请先登录")
	}
	token := strings.TrimSpace(strings.TrimPrefix(authorization, prefix))
	if token == "" {
		return userRecord{}, status.Error(codes.Unauthenticated, "登录状态无效")
	}
	tokenHash := sha256.Sum256([]byte(token))

	var user userRecord
	err := s.db.QueryRowContext(ctx, `
		SELECT u.id, u.email, u.display_name, u.password_hash, u.created_at, u.updated_at
		FROM user_sessions session
		JOIN users u ON u.id = session.user_id
		WHERE session.token_hash = $1 AND session.expires_at > $2`,
		tokenHash[:], s.now().UTC()).Scan(
		&user.ID, &user.Email, &user.DisplayName, &user.PasswordHash, &user.CreatedAt, &user.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return userRecord{}, status.Error(codes.Unauthenticated, "登录已过期，请重新登录")
	}
	if err != nil {
		return userRecord{}, status.Error(codes.Internal, "数据库暂时不可用")
	}
	return user, nil
}

func (s *Service) userByEmail(ctx context.Context, email string) (userRecord, error) {
	var user userRecord
	err := s.db.QueryRowContext(ctx, `
		SELECT id, email, display_name, password_hash, created_at, updated_at
		FROM users WHERE email = $1`, email).Scan(
		&user.ID, &user.Email, &user.DisplayName, &user.PasswordHash, &user.CreatedAt, &user.UpdatedAt)
	return user, err
}

type sessionExecutor interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func insertSession(ctx context.Context, executor sessionExecutor, userID string, tokenHash []byte, now time.Time) error {
	_, err := executor.ExecContext(ctx, `
		INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at)
		VALUES ($1, $2, $3, $4)`,
		tokenHash, userID, now, now.Add(sessionLifetime))
	return err
}

func validateProfile(rawEmail, rawDisplayName string) (string, string, error) {
	email := normalizeEmail(rawEmail)
	if !validEmail(email) {
		return "", "", status.Error(codes.InvalidArgument, "请输入有效的邮箱")
	}
	displayName := strings.TrimSpace(rawDisplayName)
	if displayName == "" || len([]rune(displayName)) > 80 {
		return "", "", status.Error(codes.InvalidArgument, "昵称长度必须为 1 到 80 个字符")
	}
	return email, displayName, nil
}

func validatePassword(password string) error {
	length := len([]byte(password))
	if length < 8 || length > 72 {
		return status.Error(codes.InvalidArgument, "密码长度必须为 8 到 72 个字符")
	}
	return nil
}

func normalizeEmail(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

func validEmail(value string) bool {
	address, err := mail.ParseAddress(value)
	return err == nil && address.Address == value && len(value) <= 254
}

func authorizationFromMetadata(ctx context.Context) string {
	values, _ := metadata.FromIncomingContext(ctx)
	for _, key := range []string{"authorization", "grpcgateway-authorization"} {
		if entries := values.Get(key); len(entries) > 0 {
			return entries[0]
		}
	}
	return ""
}

func newSessionToken() (string, []byte, error) {
	bytes := make([]byte, 32)
	if _, err := rand.Read(bytes); err != nil {
		return "", nil, err
	}
	token := base64.RawURLEncoding.EncodeToString(bytes)
	hash := sha256.Sum256([]byte(token))
	return token, hash[:], nil
}

func newID(prefix string) string {
	bytes := make([]byte, 12)
	if _, err := rand.Read(bytes); err != nil {
		panic("generate ID: " + err.Error())
	}
	return prefix + "_" + hex.EncodeToString(bytes)
}

func isUniqueViolation(err error) bool {
	var postgresError *pgconn.PgError
	return errors.As(err, &postgresError) && postgresError.Code == "23505"
}

func toProto(user userRecord) *userv1.User {
	return &userv1.User{
		Id:          user.ID,
		Email:       user.Email,
		DisplayName: user.DisplayName,
		CreatedAt:   timestamppb.New(user.CreatedAt),
		UpdatedAt:   timestamppb.New(user.UpdatedAt),
	}
}
