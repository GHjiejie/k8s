# Nginx HPA 自动扩缩容实验方案

## 一、目标

将一个作为静态资源服务器的 nginx 应用，通过 Deployment + HPA 实现基于 CPU 利用率的自动扩缩容，并通过高并发压测验证扩缩容行为。

## 二、整体架构

```
┌─────────────┐      高并发请求       ┌──────────────────────────┐
│  压测 Pod    │ ──────────────────> │ Service (ClusterIP)       │
│  (fortio)   │                     │    ↓ 负载均衡              │
└─────────────┘                     │ Deployment: nginx-static  │
                                    │  replicas: 1 → 10 (HPA)   │
                                    └──────────────────────────┘
                                              ↑ 根据 CPU 利用率
                                          HPA (autoscaling/v2)
```

## 三、关键设计点（踩坑预警）

### 1. 为什么直接压测可能不触发扩容？

nginx 服务几 KB 的小文件，CPU 消耗极低，几万 QPS 可能都打不满 100m CPU。方案核心对策：

- **给 Pod 极小的 CPU**：`requests: 50m, limits: 100m`（0.1 核）
- **让请求变"重"**：压测时请求一个 **~1MB 的大文件**（用 initContainer 通过 `dd` 生成到 emptyDir），传输大文件能显著拉高 nginx 的 CPU 占用

### 2. HPA 依赖 metrics-server

需先确认集群已安装 metrics-server（`kubectl top pod` 能出数据即正常）。orbstack 自带，第一步先验证。

### 3. HPA 利用率计算口径

CPU 利用率 = 实际使用 / **requests**（不是 limits）。所以 requests 设小，利用率很容易被打上去。

## 四、资源清单

| 资源 | 说明 |
|---|---|
| `ConfigMap` | 保留现有 index.html |
| `Deployment` | 替代现有单 Pod，`replicas: 1`；initContainer 生成 1MB 测试文件 `big.bin` 到 emptyDir；`requests: cpu 50m / mem 32Mi`，`limits: cpu 100m / mem 64Mi` |
| `Service` | ClusterIP，暴露 80 端口，给压测提供集群内固定入口 |
| `HPA` (autoscaling/v2) | `minReplicas: 1, maxReplicas: 10`，CPU 平均利用率目标 **50%** |
| 压测 Pod | `fortio/fortio` 镜像，`-c 100~200 -t 3m` 并发请求 `http://nginx-static-svc/big.bin` |

### 文件结构（frontend-demo/ 目录下）

- `nginx.yaml` —— 现有单 Pod 实验（已被本方案替代）
- `nginx-deployment.yaml` —— ConfigMap + Deployment + Service
- `hpa.yaml` —— HorizontalPodAutoscaler
- `load-test.yaml` —— 压测 Pod（可反复 exec 触发压测）

## 五、实验步骤

1. `kubectl top pod` 确认 metrics-server 可用
2. 删除现有单 Pod，apply 新清单（Deployment / Service / HPA）
3. 启动压测：

   ```bash
   kubectl exec deploy/fortio -- fortio load -c 200 -t 3m http://nginx-static-svc/big.bin
   ```

4. 另开终端观察：

   ```bash
   kubectl get hpa -w                    # 看 TARGETS 利用率飙升、REPLICAS 增长
   kubectl top pod -l app=nginx-static   # 看各副本 CPU 占用
   ```

5. 预期现象：CPU 利用率冲到 90%+ → HPA 扩容到 3~10 副本 → 利用率被分摊下降
6. 停止压测 → 等待约 5 分钟（默认缩容稳定窗口）→ 副本自动缩回 1
7. 实验完成后清理资源

## 六、可调参数（如果扩缩不明显）

| 现象 | 调整方式 |
|---|---|
| 扩不动 | 加大并发 `-c`、加大测试文件、或把 limits 降到 `50m` |
| 扩太猛 | 调小 maxReplicas，或调高目标利用率 |
| 想精细控制 | HPA 中加 `behavior` 字段自定义扩容/缩容速度与稳定窗口 |

## 七、注意事项

- 现有 `nginx-static` 单 Pod 将被删除，改由 Deployment 管理
- 所有资源部署在 `default` 命名空间（orbstack 本地集群）
- 缩容有默认 5 分钟稳定窗口，缩容比扩容慢是正常现象
