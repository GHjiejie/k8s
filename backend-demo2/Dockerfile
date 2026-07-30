FROM golang:latest AS builder

WORKDIR /app

COPY main.go  .
COPY test.txt .

RUN  CGO_ENABLED=0  GOOS=linux go build -o main main.go


# 设置golang代码运行的linux环境
FROM alpine:3.19


# 设置工作目录
 WORKDIR /app


# 将上面打包的可执行文件放在linux服务器的工作目录下

# COPY /app/main /app/
# 问题所在：它漏掉了 --from=builder 参数。
# 如果不加 --from=builder，Docker 会默认尝试从宿主机（本地磁盘）寻找 /app/main 文件，而不是从第一阶段的 builder 镜像里寻找，从而导致构建报错：SRC path "/app/main" not found。
COPY --from=builder /app/main /app/
COPY --from=builder /app/test.txt /app/

# 对外暴露端口
EXPOSE 9090
# 启动服务
CMD ["./main"]

