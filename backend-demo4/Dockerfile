FROM golang:1.24-alpine AS builder

WORKDIR /src

COPY main.go ./

RUN CGO_ENABLED=0 GOOS=linux go build \
    -trimpath \
    -ldflags="-s -w" \
    -o /out/backend-demo4 \
    main.go


FROM alpine:3.19

RUN apk add --no-cache ca-certificates \
    && addgroup -S app \
    && adduser -S app -G app

WORKDIR /app

COPY --from=builder --chown=app:app /out/backend-demo4 ./backend-demo4

USER app

EXPOSE 9000

ENTRYPOINT ["./backend-demo4"]
