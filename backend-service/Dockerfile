FROM golang:1.24-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY cmd ./cmd
COPY gen ./gen
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/backend-service ./cmd/server

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/backend-service /backend-service
EXPOSE 9090
ENTRYPOINT ["/backend-service"]
