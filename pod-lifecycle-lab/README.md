# PodScope

一个用于学习和演示 Kubernetes Pod 创建流程的交互式生命周期实验室。

## 功能

- 逐步或自动播放 Pod 从 kubeconfig / Discovery 到 Ready / EndpointSlice 的 20 个阶段
- 按 Control Plane / Worker Node 展示组件协作轨迹
- 每个步骤展示参与组件、输入输出、内部机制、API/CRI/CNI 调用、关键动作、对象字段变化、可观测信号与专用调试命令
- 区分组件内部追踪与真正写入 Kubernetes Events API 的事件
- 同步查看 Pod phase、nodeName、Pod IP、Ready 等对象状态
- 模拟 FailedScheduling、ImagePullBackOff、CrashLoopBackOff 和探针失败
- 使用真实 YAML 解析校验 Pod 清单，并用名称、命名空间、镜像、端口和资源请求驱动模拟
- 筛选、搜索和复制 Kubernetes Events，动态生成对应的 kubectl 调试命令
- 提供 Pod 核心概念学习页与四类常见故障诊断手册
- 自动保存最近 20 次成功或失败的运行记录，并支持再次运行场景
- 清单草稿、已应用清单和运行历史保存在浏览器本地
- 在“模拟 / 真实集群”之间切换；真实模式读取当前 kubeconfig，创建 Pod 后轮询对象状态和 Kubernetes Events
- 对真实操作进行二次确认，只允许创建 Pod，并拒绝 privileged、hostNetwork、hostPID、hostIPC、hostPath 与固定 nodeName
- 只允许清理由 PodScope 创建并带有 `podscope.dev/managed=true` 标签的 Pod

## 本地运行

```bash
npm install
npm run dev
```

访问 `http://127.0.0.1:5173/`。

开发服务器只监听本机，并通过本机 `kubectl` 使用当前 kubeconfig。切换到“真实集群”后，页面会显示当前 context；点击“创建真实 Pod”并确认后，资源才会提交到集群。

生产方式运行：

```bash
npm run build
npm start
```

访问 `http://127.0.0.1:4173/`。

## 验证

```bash
npm test
npm run lint
npm run build
```

模拟模式不会访问集群；真实集群模式会执行明确确认过的 Pod 创建或清理操作。
