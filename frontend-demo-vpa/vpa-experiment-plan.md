# PostgreSQL VPA 垂直扩缩容实验

## 一、目标

将一个**有状态服务**（单副本 PostgreSQL，StatefulSet + PVC）通过 VPA 实现
垂直扩缩容：由 VPA 根据实际用量自动调整 Pod 的 CPU/内存 requests，
用 pgbench 制造数据库负载，观察 **推荐 → 驱逐重建 → 注入新 requests**
的完整过程，并验证重建后数据不丢失。

**实验状态：已完成 ✅（2026-08，orbstack 本地集群）**

与 HPA 实验（`frontend-demo-hpa`，无状态 nginx）的对照：

| | HPA 实验 | 本实验（VPA） |
|---|---|---|
| 对象 | 无状态 nginx（Deployment） | 有状态 PostgreSQL（StatefulSet + PVC） |
| 扩缩维度 | 横向：副本数 1 ↔ 10 | 纵向：单 Pod CPU/内存 requests |
| 落地方式 | 增删 Pod，业务无感 | **驱逐重建 Pod，秒级停机** |
| 数据来源 | metrics-server（实时利用率） | metrics-server 历史聚合（推荐值） |

## 二、整体架构

```
┌─────────────────┐   pgbench 压测     ┌────────────────────────────┐
│ pgbench-client  │ ─────────────────> │ StatefulSet: postgres-vpa   │
│ (kubectl run    │   连接数逐步加压     │  replicas: 1 (有状态)        │
│  临时 Pod)      │                    │  PVC 1Gi (local-path)      │
└─────────────────┘                    └────────────────────────────┘
         ↑ headless Svc                           ↑
         postgres-vpa-svc          ┌──────────────┴───────────────┐
                                   │ VPA 三组件 (kube-system)      │
                                   │  Recommender → 聚合历史算推荐  │
                                   │  Updater     → 驱逐不符的 Pod  │
                                   │  Admission   → 重建时注入新值  │
                                   └──────────────────────────────┘
```

VPA 一个控制周期：**Recommender** 持续消费 metrics-server 的历史用量，
为每个容器算出推荐值并写回 VPA 对象的 `status.recommendation`；
**Updater** 发现运行中 Pod 的 requests 落在推荐范围外就驱逐它；
**Admission Controller**（mutating webhook）在 Pod 重建时把推荐值写进
`spec.containers[].resources`。StatefulSet 重建同名 Pod、挂回同一 PVC，
数据因此不受影响。

## 三、前置条件

### 1. metrics-server

HPA 实验已部署（`frontend-demo-hpa/metrics-server.yaml`），本实验直接复用：

```bash
kubectl top pod   # 有输出即正常
```

### 2. 安装 VPA 组件（K8s 不内置）

```bash
git clone https://github.com/kubernetes/autoscaler.git
cd autoscaler/vertical-pod-autoscaler
./hack/vpa-up.sh
kubectl get pods -n kube-system | grep vpa   # 三个组件都应 Running
```

### 3. ⚠️ 关键坑：updater 默认不动单副本控制器

VPA Updater 默认参数 `--min-replicas=2`：目标控制器存活副本数小于 2 时
**拒绝驱逐**，以免把唯一副本打死。单副本 PG 正是本实验主体，不解决这
一点 Pod 永远不会被更新：

```bash
kubectl patch deployment vpa-updater -n kube-system --type json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--min-replicas=1"}]'
```

生产环境请保持默认值 2——本操作仅为本地实验放行单副本驱逐。

### 4. StorageClass

已确认集群默认 `local-path`（WaitForFirstConsumer，Pod 调度后才绑卷，正常）。

## 四、资源清单

| 资源 | 文件 | 说明 |
|---|---|---|
| Service | `postgres-statefulset.yaml` | headless `postgres-vpa-svc`，StatefulSet 稳定网络标识 |
| StatefulSet | `postgres-statefulset.yaml` | postgres:16-alpine，1 副本，PVC 1Gi；`shared_buffers=64MB`；requests `cpu 100m / mem 128Mi`，**不设 limits** |
| VPA | `vpa.yaml` | target 指向 StatefulSet；`updateMode: Off` 起步；`minAllowed 50m/64Mi`，`maxAllowed 1/2Gi`；`controlledValues: RequestsOnly` |
| 压测脚本 | `pgbench-load.sh` | 集群内临时 Pod 跑 pgbench/psql：init / run / marker / check 四个子命令 |

### 关键设计点

1. **requests 故意设小**：VPA 推荐值 = 实际用量 + 安全余量。requests 越小，
   负载一来"推荐值超出现值"的差距越快出现，越早触发驱逐更新。
2. **不设 limits**：VPA 默认 `controlledValues=RequestsAndLimits` 会按
   request 缩放比例**连带改 limits**，干扰观察；且 DB 类负载通常希望保留
   突发空间。`vpa.yaml` 中显式声明 `RequestsOnly` 表明意图。
3. **靠连接数压内存**：PostgreSQL 每个连接一个 backend 进程（数 MB~数十 MB）。
   pgbench `-c 10 → 50` 分阶段加压，内存占用随连接数阶梯上涨，驱动 VPA
   内存推荐值上升——比单纯打 CPU 更能体现数据库的垂直扩容场景。
4. **PGDATA 用子目录**：PVC 根目录的 `lost+found` 会导致 initdb 失败，
   镜像官方惯例是指向挂载点下的 `pgdata` 子目录。

## 五、实验步骤

### 阶段一：部署与基线

```bash
# 1. 安装 VPA 组件并放行单副本驱逐（见前置条件 2、3）

# 2. 部署 PG 与 VPA（updateMode: Off，只推荐不动 Pod）
kubectl apply -f postgres-statefulset.yaml -f vpa.yaml
kubectl rollout status statefulset/postgres-vpa

# 3. 初始化压测数据（scale=10，约 150MB）
./pgbench-load.sh init

# 4. 写入标记行，供阶段三验证数据持久性
./pgbench-load.sh marker
```

### 阶段二：观察推荐（Off 模式，安全无副作用）

```bash
# 持续负载 10 分钟以上（VPA 首次推荐需几分钟，基于历史聚合，越久越准）
./pgbench-load.sh run 10 300    # 先 10 连接热身
./pgbench-load.sh run 50 600    # 再加到 50 连接，推高内存

# 另开终端持续观察（监控命令详见本节末"持续监控命令速查"）
kubectl get vpa postgres-vpa -w         # 推荐值出现在 status.recommendation:
                                        #   target / lowerBound / upperBound
watch -n 5 kubectl top pod postgres-vpa-0   # 实际用量 vs requests(100m/128Mi)
```

`recommendation` 三个值的含义：

- **target**：建议设置的 requests
- **lowerBound**：低于此值 Updater 认为必须驱逐更新
- **upperBound**：高于此值视为资源浪费（Off 模式下仅作参考）

### 阶段三：自动垂直扩容（Recreate 模式，核心环节）

```bash
# 1. 切换模式（压测保持运行，观察驱逐对业务的影响）
kubectl patch vpa postgres-vpa --type merge \
  -p '{"spec":{"updatePolicy":{"updateMode":"Recreate"}}}'

# 2. 观察驱逐 → 重建 → 注入新 requests 全过程
kubectl get pod postgres-vpa-0 -w
kubectl get events --sort-by=.lastTimestamp | grep -i vpa

# 3. 确认 requests 已被更新为推荐值
kubectl get pod postgres-vpa-0 \
  -o jsonpath='{.spec.containers[0].resources}'

# 4. 验证数据：标记行仍在 → 垂直扩缩容对有状态服务是安全的
./pgbench-load.sh check
```

预期时间线：

```
patch 后 ~1 分钟内: Updater 驱逐 postgres-vpa-0（Evicted）
                    pgbench 连接中断报错（单副本 = 秒级停机）
重建:               StatefulSet 拉起同名 Pod，挂回同一 PVC
                    admission webhook 注入推荐 requests
恢复:               readiness 通过，pgbench 重连恢复，数据完好
```

### 阶段四：缩容观察（可选）

停止压测后观察 `kubectl get vpa`：推荐值回落**很慢**——Recommender 基于
数小时的历史窗口聚合，且内存推荐有 OOM 保护（OOM 后推荐值上浮 20% 并
记入长期历史）。这体现 VPA **"扩容跟随、缩容保守"** 的特性，与 HPA 的
缩容稳定窗口（默认 300s）思路一致但尺度大得多。

### 持续监控命令速查

实验全程建议开 3 个终端并行观察（macOS 无内置 `watch`，可
`brew install watch`，或用下面的循环替代）：

```bash
# 终端 1：推荐值变化（核心）
kubectl get vpa postgres-vpa -w
# -w 输出不够直观时用循环版：只看 recommendation 字段
while true; do
  clear
  kubectl get vpa postgres-vpa \
    -o jsonpath='{.status.recommendation.containerRecommendations}' | jq .
  sleep 5
done

# 终端 2：实际资源用量（对比推荐值是否合理）
watch -n 5 kubectl top pod postgres-vpa-0 --containers

# 终端 3：Pod 驱逐/重建 + requests 注入结果（切 Recreate 后必看）
kubectl get pod postgres-vpa-0 -w
# 另开窗口看 requests 是否被 webhook 改成推荐值
watch -n 5 "kubectl get pod postgres-vpa-0 \
  -o jsonpath='{.spec.containers[0].resources.requests}'"

# 辅助：VPA 相关事件（排查"为什么不推荐/不驱逐/驱逐了没效果"）
kubectl get events -w --field-selector involvedObject.name=postgres-vpa
```

提示：`Off` 模式下 `.status.recommendation` 刚部署时为空属正常——
Recommender 需要几分钟积累监控数据后才产出首个推荐值。

## 六、实验结果（实测数据）

### 阶段二：推荐值生成（Off 模式）

50 连接 pgbench 加压后几分钟内即出现推荐值（比预期快）：

| 指标 | 实际用量（kubectl top） | 当前 requests | VPA 推荐 target | lowerBound | upperBound |
|---|---|---|---|---|---|
| CPU | **1038m** | 100m | **1**（封顶；uncapped 1311m） | 50m | 1 |
| 内存 | **292Mi** | 128Mi | **~308Mi → 392Mi**（随负载持续上涨） | 250Mi | 2Gi |

- CPU 实际用量是 requests 的 **10 倍**，推荐值直接顶到 `maxAllowed: 1`；
  `uncappedTarget: 1311m` 显示了不设上限时 VPA 想给的值
- 内存推荐随连接数/负载持续爬坡，符合"连接数驱动内存"的设计预期

### 阶段三：Recreate 驱逐与注入（含一次重大排障）

切到 Recreate 后 updater **每分钟驱逐一次** Pod，但重建后 requests 始终是
模板的 100m/128Mi——**admission webhook 没有注入推荐值**。

**根因**：`vpa-up.sh` 在 macOS 上调用系统自带的 LibreSSL 生成证书，
产出的 CA 证书**缺少 `Basic Constraints: CA:TRUE` 扩展**（只有一个意义
不明的 SAN）。Go（apiserver）和 OpenSSL 3.x 拒绝把这样的证书当作信任锚
——apiserver 调用 webhook 时 TLS 握手失败（admission-controller 日志
`remote error: tls: bad certificate`），而 webhook `failurePolicy: Ignore`
**静默跳过注入**，Pod 以原始模板创建。updater 看到 requests 仍不符，
下一分钟再次驱逐，形成死循环。

**排查路径**（值得复用）：

1. updater 日志确认驱逐在发生（`Evicting pod` + `EvictedByVPA` 事件）
2. admission-controller 日志发现 TLS handshake error，时间点与驱逐一一对应
3. 对比 webhook caBundle 与 secret 中 CA 指纹——一致；证书 SAN、EKU 均正常
4. macOS 自带 `openssl s_client -CAfile` 验证**通过**（LibreSSL 校验宽松，
   误导性极强）
5. 换集群内 curl（OpenSSL 3.x）验证：**`invalid CA certificate`** —— 锁定 CA 不合规

**修复**：用显式扩展重新生成 CA（`basicConstraints=critical,CA:TRUE` +
`keyUsage=critical,keyCertSign,cRLSign`）和服务端证书，更新
`kube-system/vpa-tls-certs` Secret 与 webhook caBundle，重启
admission-controller。下一轮驱逐即注入成功：

```
Pod requests: 100m/128Mi → 50m/392Mi
```

注意 CPU 被**下调**到了 `minAllowed: 50m`——驱逐发生时压测已停，CPU 推荐值
回落到 minAllowed 以下被钳制。**VPA 在驱逐时刻应用的是当时的推荐值，
扩容缩容都走同一条路径。**

### 第二轮加压：垂直扩容的完整闭环 + 停机实证

50 连接再压 300s：

```
00:00-00:20  pgbench 稳定 ~4400 TPS, 延迟 ~11ms, 0 失败
00:20        VPA 驱逐 Pod → 50 个连接全部收到
             "FATAL: terminating connection due to administrator command"
             pgbench 整体中止（Run was aborted）
+10s         Pod 重建完成，requests 更新为 50m/523Mi（内存 392→523Mi，
             跟随负载二次上调），pgbench 数据完好
```

### 数据持久性验证

压测前写入的标记行 `vpa_marker(1, 'before-vpa-rescale')`，在经历
**十余次驱逐重建**（排障期间 updater 每分钟驱逐一次）后依然存在——
PVC 与 Pod 生命周期解耦，垂直扩缩容对有状态服务的数据是安全的。

### 核心结论

1. **VPA 落地 = 驱逐重建，单副本有状态服务必然有秒级停机**，且停机
   时机由 updater 决定，不受业务低峰控制。生产对 DB 建议 `Off` 模式 +
   人工维护窗口。
2. **`failurePolicy: Ignore` 让 webhook 故障完全静默**——唯一表象是
   "驱逐了但没效果"。排查 VPA 不生效时，先看 admission-controller 日志。
3. **macOS 上用 `vpa-up.sh` 必须检查 CA 证书扩展**（LibreSSL 生成的 CA
   缺 `CA:TRUE`）。重装 VPA 后建议直接跑一遍 curl 验证。
4. VPA 推荐值是**驱逐时刻的瞬时值**：负载停止后驱逐会缩容；
   `minAllowed/maxAllowed` 是重要的安全边界。
5. 内存推荐的爬坡/回落都比 CPU 慢得多（历史窗口聚合 + OOM 保护），
   适合"渐进式"观察。

## 七、可调参数

| 现象 | 调整方式 |
|---|---|
| 推荐值迟迟不出现 | VPA 依赖历史数据，至少等 5~10 分钟；确认 metrics-server 正常 |
| 推荐值太小触发不了驱逐 | 加大连接数 `-c 50`、延长 `-T`；或检查是否触到 `minAllowed` |
| Pod 一直不被驱逐 | 检查 updater 是否已 patch `--min-replicas=1`；确认 VPA 为 Recreate |
| 推荐值超过节点能力 | 收窄 `maxAllowed`；或换更大节点 |

## 八、注意事项

- **postgres 镜像传启动参数必须用 `args` 而非 `command`**：`command` 会
  覆盖镜像 entrypoint（docker-entrypoint.sh），postgres 以 root 直接启动
  会拒绝运行（`"root" execution of the PostgreSQL server is not permitted`）。
- **⚠️ macOS 安装 VPA 的证书坑**：`vpa-up.sh` 用系统 LibreSSL 生成的 CA
  缺少 `CA:TRUE` 扩展，apiserver 无法验证 webhook 证书，且
  `failurePolicy: Ignore` 使故障静默（现象：updater 反复驱逐但 requests
  不变）。修复方式见"实验结果-阶段三"。验证方法：集群内用
  OpenSSL 3.x 客户端（如 curlimages/curl）带 CA 访问 webhook，
  不要用 macOS 自带的 LibreSSL 验证（它宽松到会放过坏 CA）。
- **VPA 与 HPA 冲突**：不要对同一负载同时用 VPA（CPU/内存）和 HPA
  （CPU/内存利用率）——HPA 的利用率分母会被 VPA 改动，两者互相打架。
  生产组合方案是 VPA 管 requests + HPA 用自定义指标（QPS）。
- **单副本有状态服务慎用 Recreate**：驱逐 = 秒级停机。生产上 DB 常用
  `Off` 模式只出推荐值，人工在维护窗口应用。
- **VPA 更新的是 requests**：调度按 requests 算账，requests 被调大后
  可能出现 Pod 调度不下的情况（本地单节点实验注意 `maxAllowed`）。
- updater 默认 `--min-replicas=2`，单副本目标不驱逐；本实验已 patch 成 1，
  **重装/升级 VPA 后需要重新 patch**。
- VPA webhook 证书由 `vpa-up.sh` 生成，重装集群后需重新执行。
- 所有资源在 `default` 命名空间；清理：

  ```bash
  kubectl delete -f vpa.yaml -f postgres-statefulset.yaml
  kubectl delete pvc data-postgres-vpa-0   # PVC 不随 StatefulSet 删除
  cd autoscaler/vertical-pod-autoscaler && ./hack/vpa-down.sh
  ```
