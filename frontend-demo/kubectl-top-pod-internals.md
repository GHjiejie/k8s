# kubectl top pod 底层原理：指标采集全链路解析

`kubectl top pod` 看似简单，底层其实串起了一条完整的指标采集链路。
本文按数据流向逐层拆解。

## 一、整体链路图

```
kubectl top pod
    │
    │ ① GET /apis/metrics.k8s.io/v1beta1/pods
    ▼
kube-apiserver
    │
    │ ② API 聚合层转发（APIService 路由）
    ▼
metrics-server（集群中的一个普通 Pod）
    │
    │ ③ 定期抓取（每 15s，不是请求时才抓！）
    ▼
kubelet（每个节点上，:10250/metrics/resource）
    │
    │ ④ 内嵌 cAdvisor 读取
    ▼
容器 cgroup（cpu.stat / memory.stat）
    │
    │ ⑤ 最底层数据来源
    ▼
Linux 内核（进程级 CPU 时间、内存页统计）
```

## 二、逐环节详解

### ① kubectl → API Server

`kubectl top pod` 并不是查普通 Pod 资源，而是请求一个**独立扩展 API**：

```
GET https://<apiserver>/apis/metrics.k8s.io/v1beta1/namespaces/default/pods
```

`metrics.k8s.io` 这个 API 组不是 Kubernetes 自带的，是 metrics-server 注册进来的。

### ② API 聚合层（Aggregation Layer）

API Server 怎么知道这个请求该给谁？靠 metrics-server 安装清单里的 APIService 对象：

```yaml
kind: APIService
metadata:
  name: v1beta1.metrics.k8s.io   # 注册"我负责这个 API 组"
spec:
  service:
    name: metrics-server          # 转发给 kube-system 里的 metrics-server
    namespace: kube-system
```

API Server 收到 `metrics.k8s.io` 的请求后，通过聚合层将其**反向代理**给
metrics-server Pod。验证方式：

```bash
kubectl get apiservice v1beta1.metrics.k8s.io
kubectl get --raw /apis/metrics.k8s.io/v1beta1/pods   # 绕过 kubectl top 直接看原始数据
```

### ③ metrics-server —— 关键误解点

**它不是收到请求才去采集数据**，而是一个"定期抓取 + 内存缓存"的模型：

- 启动后按 `--metric-resolution=15s` 的周期，主动抓取**每个节点** kubelet 的
  `/metrics/resource` 端点
- 抓到的数据只存在**内存里**（不落盘、不持久化，重启即丢失）
- 收到 kubectl 的请求时，只是把内存里最近一次抓取的结果返回

这就是 `kubectl top` 数据有 **15~30 秒延迟**的根因——你看到的永远是上一个
抓取周期的数据。

> 补充：本地集群（如 orbstack）的 kubelet 使用自签名证书，metrics-server
> 默认无法通过 TLS 校验连接 kubelet 的 10250 端口，因此安装时需要添加
> `--kubelet-insecure-tls` 参数。

### ④ kubelet + cAdvisor

kubelet 内部嵌入了 **cAdvisor**（Container Advisor），它才是真正干活的：

- 通过容器运行时（containerd）拿到节点上所有容器列表
- 逐个读取每个容器对应的 **cgroup** 统计文件

### ⑤ cgroup —— 数据的真正源头

Linux 内核的 cgroup 子系统为每个容器维护统计：

```bash
# CPU: 容器累计消耗的 CPU 时间
/sys/fs/cgroup/cpu.stat          → usage_usec

# 内存: 当前常驻内存
/sys/fs/cgroup/memory.stat       → rss / working_set
```

metrics-server 拿到的是**累计值**，通过相邻两个抓取周期的**差值 ÷ 时间间隔**
算出速率，再换算成 `kubectl top` 显示的 `49m`（毫核）。内存显示的 `11Mi` 是
**working set**（实际工作集），这也是 OOM Kill 的判定依据。

## 三、由此推导的重要结论

1. **数据必然有延迟**：最坏情况 = 抓取周期 15s + 查询时机偏差。观察实时压测时
   曲线总是"慢半拍"。
2. **HPA 和 kubectl top 用的是同一份数据**：HPA controller 也是周期性查询
   `metrics.k8s.io` API 做决策的，因此 HPA 的反应同样受 15s 采样周期限制。
3. **没有历史数据**：metrics-server 只保留最近一个窗口的值。想看趋势图/回溯，
   必须上 Prometheus（拉取 + 持久化模型）。
4. **数据不可信的时刻**：Pod 刚启动的前 15~30 秒、`kubectl top` 报
   `Metrics not available` 时，都是还没完成首次抓取。

## 四、亲手验证

```bash
# 查看原始指标数据（替换为实际 Pod 名）
kubectl get --raw /apis/metrics.k8s.io/v1beta1/namespaces/default/pods/<pod-name> | jq
```

返回示例（节选）：

```json
{
  "kind": "PodMetrics",
  "metadata": { "name": "nginx-static-xxx", "timestamp": "..." },
  "containers": [
    {
      "name": "nginx",
      "usage": { "cpu": "49m", "memory": "11Mi" }
    }
  ]
}
```
