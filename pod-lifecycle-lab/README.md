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

## 本地运行

```bash
npm install
npm run dev
```

访问 `http://127.0.0.1:5173/`。

## 验证

```bash
npm test
npm run lint
npm run build
```

当前版本为前端教学模拟器，不会向真实 Kubernetes 集群提交资源。
