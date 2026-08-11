# Nginx HPA 自动扩缩容实验

## 一、目标

将一个作为静态资源服务器的 nginx 应用，通过 Deployment + HPA 实现基于 CPU 利用率的自动扩缩容，并通过高并发压测验证扩缩容行为。

**实验状态：已完成 ✅（2026-08，orbstack 本地集群）**

## 二、整体架构

```
┌──────────────┐      高并发请求       ┌──────────────────────────┐
│ 压测脚本      │ ──────────────────> │ Service (ClusterIP)       │
│ load_test.py │   直连 ClusterIP     │    ↓ 负载均衡              │
│ (本机 Python)│                     │ Deployment: nginx-static  │
└──────────────┘                     │  replicas: 1 ↔ 10 (HPA)   │
                                     └──────────────────────────┘
                                               ↑ 根据 CPU 利用率
                                           HPA (autoscaling/v2)
```

> OrbStack 本地集群的 ClusterIP / Pod IP 可从 macOS 宿主机直接访问，
> 无需 `kubectl port-forward`。

## 三、前置条件：metrics-server

HPA 依赖 metrics-server 提供 CPU 指标。orbstack 集群默认未安装，需手动部署：

```bash
kubectl apply -f metrics-server.yaml
```

本目录下的 `metrics-server.yaml` 为官方 v0.9.0 清单，唯一改动是添加了
`--kubelet-insecure-tls` 参数（本地集群 kubelet 使用自签名证书，不跳过
TLS 校验 metrics-server 无法连接 kubelet）。

验证：`kubectl top pod` 能输出数据即正常。

## 四、资源清单

| 资源 | 文件 | 说明 |
|---|---|---|
| ConfigMap | `nginx-deployment.yaml` | 存放 index.html |
| Deployment | `nginx-deployment.yaml` | `replicas: 1`；initContainer 用 `dd` 生成 1MB 测试文件 `big.bin` 到 emptyDir；resources: `requests: cpu 10m / mem 16Mi`，`limits: cpu 25m / mem 32Mi` |
| Service | `nginx-deployment.yaml` | ClusterIP `192.168.194.151`，压测入口 |
| HPA | `hpa.yaml` | `minReplicas: 1, maxReplicas: 10`，CPU 平均利用率目标 50%，含自定义 `behavior` 扩缩容策略 |
| 压测脚本 | `load_test.py` | Python 多线程压测（仅标准库），从本机直连 ClusterIP |

### 关键设计点

1. **CPU 故意设得很小**：HPA 利用率 = 实际使用 / **requests**。requests 越小，
   同样负载算出的利用率越高，越容易触发扩容。
2. **压测请求 1MB 大文件而非小首页**：nginx 用 sendfile 零拷贝传静态文件，
   小文件 CPU 消耗极低，几万 QPS 都难打满 CPU；大文件传输才能制造真实压力。
3. **不要用过高并发**：曾测试 `-c 10000`，客户端连接大面积 `i/o timeout`，
   请求根本没到达 nginx（0 bytes），压测直接中止——**客户端先崩了，服务端
   无负载，HPA 自然不会扩容**。200 并发是稳妥的选择。

## 五、实验步骤

1. 确认 metrics-server 可用：`kubectl top pod`
2. 部署资源：

   ```bash
   kubectl apply -f nginx-deployment.yaml -f hpa.yaml
   ```

3. 启动压测（本机直接运行，无需 port-forward）：

   ```bash
   python3 load_test.py -c 200 -t 180
   ```

   参数：`-c` 并发数，`-t` 时长(秒)，`-u` 自定义目标 URL。

4. 另开终端观察：

   ```bash
   kubectl top pod -l app=nginx-static --watch   # 各副本 CPU/内存
   kubectl get hpa -w                            # 扩缩容事件
   kubectl describe hpa nginx-static-hpa         # 扩缩容决策细节(Events)
   ```

## 六、实验结果（实测数据）

### 压测报告（200 并发 × 180s）

| 指标 | 数值 |
|---|---|
| 总请求 | 75,139 次，**0 失败** |
| 平均 RPS | 416.5 |
| 平均延迟 | ~470ms |
| 总传输量 | ~73 GB |

### 扩缩容全过程

```
压测前:  1 副本, CPU ~0%
压测中:  单 Pod CPU 打满 (49m/50m) → HPA 扩容 1 → 2
         → 流量分摊, 平均利用率回落至 46~49%, 稳定在目标线附近
压测后:  CPU 跌至 ~0% → 5 分钟缩容稳定窗口 → 自动缩容 2 → 1
```

HPA 表现出典型的控制收敛行为：利用率围绕 50% 目标线小幅波动，
副本数保持稳定，不会频繁抖动。

### 第二轮：1000 并发过载测试（resources 调小后）

将 resources 调小为 `requests: 10m / limits: 25m` 后，用 `-c 1000` 压测：

| 现象 | 数据 |
|---|---|
| HPA 灵敏度 | CPU 瞬间冲到 **250%/50%**，秒级扩容 **1 → 10（打满上限）** |
| 客户端过载 | 前 50 秒完成请求数为 0（1000 线程全部卡在连接队列） |
| 错误率 | 超时错误累计 62,000+，成功请求仅 ~2,500，**错误率约 96%** |
| 吞吐反降 | 212MB/s，远低于 200 并发时的 450MB/s |

**结论：并发不是越高越好。** 单 Pod CPU 极小（25m）时，accept 队列被瞬间
塞满，连接排队超时，客户端先崩溃。本实验的并发甜蜜点在 **200~400**。
想测试更高负载，应让 HPA 先把副本扩起来分担流量，而不是一口气堆高并发。

### 缩容观察

- 压测停止后 CPU 跌至 0%，但副本数不会立刻下降
- 默认缩容稳定窗口 **300s**：HPA 取过去 5 分钟内推荐值的最大值，
  必须连续 5 分钟推荐值都低于当前副本数才会缩容（防止流量抖动导致副本震荡）
- 实测缩容过程：10 → 2 → 1，窗口一过缩容很快（默认每 15s 最多缩 100%）

### HPA behavior 自定义策略

`hpa.yaml` 中已配置（实验后期调优）：

```yaml
behavior:
  scaleDown:
    stabilizationWindowSeconds: 60   # 缩容观察窗口: 300s → 60s
    policies:
      - type: Pods
        value: 2                     # 每次最多缩 2 个，更平滑
        periodSeconds: 30
  scaleUp:
    stabilizationWindowSeconds: 0    # 扩容立即响应（默认值）
    policies:
      - type: Pods
        value: 4                     # 每次最多扩 4 个
        periodSeconds: 15
      - type: Percent
        value: 100                   # 或每次最多翻倍，取两者较大值
        periodSeconds: 15
```

设计原则：**扩容激进、缩容保守**——快速应对流量突增，缓慢释放资源防止抖动。

### 第三轮：behavior 策略验证（200 并发，25m limit）

配置自定义 `behavior` 后再次压测（`-c 200 -t 180`），验证扩缩容节奏：

**HPA 时间线：**

```
扩容: cpu 0% → 250% → 230% → 100% → 42% ...
      副本 1 → 5 → 10（每 15s 最多 +4 或翻倍取大者，30 秒内打满上限）
稳态: cpu 在 42%~83% 间围绕 50% 目标波动收敛
缩容: 压测停止约 1 分钟后开始，10 → 8 → 6 → 4 → 2 → 1
      （每次恰好缩 2 个，与 scaleDown 策略 value: 2 / 30s 精确吻合）
```

**压测数据：**

| 指标 | 数值 |
|---|---|
| 成功 / 失败 | 34,453 / 875（错误率 ~2.5%） |
| 平均 RPS | 184 |
| 冷启动现象 | 前 10 秒完成请求为 0，初始延迟 7403ms；875 次失败几乎全部集中在扩容完成前的窗口 |

### 三轮实验对比

| | 第一轮（100m limit） | 第二轮（25m limit） | 第三轮（25m + behavior） |
|---|---|---|---|
| 压测方式 | 200 并发 | 1000 并发 | 200 并发 |
| 扩容灵敏度 | 刚好触发 | 瞬间 250%，直冲上限 | 同左 |
| 扩容速度 | 1 → 2 | 1 → 10 | 1 → 5 → 10 |
| 缩容 | 等 5 分钟，一步到位 | 等 5 分钟，10 → 2 → 1 | 等 1 分钟，每次 2 个平滑缩 |
| 错误率 | 0% | ~96%（客户端过载） | ~2.5%（集中在冷启动窗口） |
| 平均 RPS | 416 | ~150（有效吞吐极低） | 184（CPU 总预算变小的天花板） |

### 核心工程启示

**HPA 扩容再快也有秒级延迟。** 第三轮中，扩容完成前的冷启动窗口内
875 次请求失败、延迟高达 7.4s。生产环境应对流量洪峰，仅靠 HPA 不够，
通常需要组合手段：

- 提高 `minReplicas`（预热副本，牺牲资源换冗余）
- 网关层限流/排队（如 higress、nginx ingress 的 rate limiting）
- 基于流量指标（QPS）而非 CPU 的 HPA（自定义指标 + Prometheus Adapter）

## 七、可调参数

| 现象 | 调整方式 |
|---|---|
| 扩不动 | 加大并发 `-c`、加大测试文件（initContainer 里 `count=50`）、或进一步压小 CPU limits |
| 扩太猛 | 调小 maxReplicas，或调高目标利用率 |
| 精细控制 | HPA 中加 `behavior` 字段自定义扩/缩容速度与稳定窗口（可缩短默认 5 分钟的缩容等待） |

## 八、注意事项

- 缩容有默认 5 分钟稳定窗口，缩容比扩容慢是正常现象
- metrics-server 采样周期 15s（`--metric-resolution=15s`），`kubectl top`
  数据有 15~30 秒延迟
- 压测统一使用 `load_test.py`（fortio Pod 方案已废弃并移除）
- 所有资源在 `default` 命名空间；Service ClusterIP 变化后需同步更新
  `load_test.py` 的默认 URL（`kubectl get svc nginx-static-svc` 查看）
