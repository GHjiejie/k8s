const stepTemplates = [
  {
    id: 'client-prepare', lane: 'control', phase: '客户端', component: 'kubectl', title: '准备请求上下文', short: 'kubeconfig · discovery', podPhase: '—', condition: '资源尚未创建',
    description: ({ resource }) => `kubectl 读取当前上下文，为 ${resource} 选择集群、用户与命名空间，并确定 Pod 对应的 REST 资源路径。`,
    mechanism: '客户端先从 kubeconfig 合并配置，再通过 API Discovery 和 RESTMapper 将 apiVersion/kind 映射为具体 HTTP 路径。YAML 会被反序列化为结构化对象，并在本地完成基础编码。',
    input: ({ resource }) => `Pod YAML：${resource}`,
    operations: () => ['合并 KUBECONFIG 并选择 current-context', '通过 Discovery 解析 v1/Pod → core/v1/pods', '序列化对象并准备认证凭据与 TLS 配置'],
    output: () => '一个可发送的 REST 请求配置；API Server 中还没有任何新对象。',
    api: () => 'GET /api · GET /api/v1',
    stateChanges: () => [{ path: 'client.restMapping', value: 'v1/Pod → /api/v1/pods' }, { path: 'server object', value: '不存在' }],
    signals: () => ['kubectl --v=8 可查看 Discovery 与请求 URL', '客户端失败不会产生 Kubernetes Event'],
    commands: ({ name, namespace }) => [`kubectl config current-context`, `kubectl explain pod.spec`, `kubectl create -f pod.yaml -n ${namespace} --dry-run=client -o yaml # ${name}`],
  },
  {
    id: 'request', lane: 'control', phase: '请求入口', component: 'kube-apiserver', title: '发送 HTTPS 创建请求', short: 'POST · TLS · JSON', podPhase: '—', condition: '请求进入 API Server',
    description: ({ namespace }) => `kubectl 向 ${namespace} 命名空间的 Pods 集合发送 POST，请求体包含完整 Pod 对象。`,
    mechanism: '客户端与 kube-apiserver 建立 TLS 连接，提交 JSON 或 Protobuf 请求。API Server 解码 Content-Type、解析 URL、设置 requestInfo，并为本次请求建立审计上下文。',
    input: () => 'HTTP headers、认证信息和序列化后的 Pod 对象',
    operations: () => ['完成 TLS 握手并校验 API Server 证书', '解析 verb=create、resource=pods、namespace', '解码请求体并建立审计事件上下文'],
    output: () => '一个进入通用 API Handler 链的 create 请求。',
    api: ({ namespace }) => `POST /api/v1/namespaces/${namespace}/pods`,
    stateChanges: () => [{ path: 'audit.stage', value: 'RequestReceived' }, { path: 'request.verb', value: 'create' }],
    signals: () => ['API Server audit log: RequestReceived', 'TLS、DNS 或连接失败只会在 kubectl 客户端显示'],
    commands: ({ namespace }) => [`kubectl create -f pod.yaml -n ${namespace} --v=8`, 'kubectl cluster-info'],
  },
  {
    id: 'authentication', lane: 'control', phase: '访问控制', component: 'Authenticator chain', title: '认证调用方身份', short: '证书 · Token · OIDC', podPhase: '—', condition: 'UserInfo 已建立',
    description: () => 'API Server 依次尝试已配置的认证器，将证书、Bearer Token 或外部身份转换为统一的 UserInfo。',
    mechanism: '认证器链可能包含客户端证书、ServiceAccount Token、OIDC、Webhook 等。第一个成功的认证器返回用户名、UID 和 groups；全部失败则返回 401。',
    input: () => 'TLS 客户端证书或 Authorization header',
    operations: () => ['从请求中提取认证材料', '按配置顺序调用认证器', '生成 user.Info 并加入 system:authenticated 组'],
    output: () => '已认证的用户身份，或 HTTP 401 Unauthorized。',
    api: () => 'Authenticator → user.Info',
    stateChanges: () => [{ path: 'request.user.username', value: '当前 kubectl 用户' }, { path: 'request.user.groups', value: 'system:authenticated' }],
    signals: () => ['失败响应：401 Unauthorized', '审计日志包含 user.username 与 user.groups'],
    commands: () => ['kubectl auth whoami', 'kubectl config view --minify --raw'],
  },
  {
    id: 'authorization', lane: 'control', phase: '访问控制', component: 'Authorizer chain', title: '检查创建权限', short: 'RBAC · authorize', podPhase: '—', condition: 'create pods 已允许',
    description: ({ namespace }) => `授权器判断当前用户是否可以在 ${namespace} 中执行 create pods。`,
    mechanism: 'RBAC、Node、Webhook 等授权器接收 AttributesRecord。结果可以是 Allow、Deny 或 NoOpinion；若没有授权器明确允许，请求被拒绝并返回 403。',
    input: ({ namespace }) => `user + verb=create + resource=pods + namespace=${namespace}`,
    operations: () => ['构造授权属性记录', '匹配 Role/ClusterRole 中的 PolicyRule', '检查 RoleBinding/ClusterRoleBinding 主体关系'],
    output: () => '授权 Allow，或 HTTP 403 Forbidden。',
    api: () => 'Authorizer.Authorize(attributes)',
    stateChanges: () => [{ path: 'authorization.decision', value: 'allow' }],
    signals: () => ['失败响应：403 Forbidden', '审计日志 annotations.authorization.k8s.io/decision'],
    commands: ({ namespace }) => [`kubectl auth can-i create pods -n ${namespace}`, `kubectl get rolebinding,clusterrolebinding -n ${namespace}`],
  },
  {
    id: 'mutating-admission', lane: 'control', phase: '准入控制', component: 'Admission chain', title: '执行变更型准入', short: 'Mutate · JSONPatch', podPhase: '—', condition: '对象已完成变更',
    description: () => '内置 Mutating Admission Controllers 与 MutatingAdmissionWebhook 可以为 Pod 注入默认字段、标签、sidecar 或安全配置。',
    mechanism: '变更插件按顺序执行，Webhook 返回 JSONPatch。发生对象变更后，支持 reinvocation 的插件可能再次运行。常见平台会在这里注入 sidecar、环境变量和镜像拉取凭据。',
    input: () => '原始 Pod 对象与 AdmissionReview 请求上下文',
    operations: () => ['执行 NamespaceLifecycle、ServiceAccount 等内置插件', '调用匹配的 MutatingAdmissionWebhook', '应用 JSONPatch 并记录变更后的对象'],
    output: () => '完成 mutation 的 Pod 对象；它可能已不同于用户提交的 YAML。',
    api: () => 'AdmissionReview v1 · response.patch',
    stateChanges: ({ serviceAccountName }) => [{ path: 'spec.serviceAccountName', value: serviceAccountName }, { path: 'metadata.annotations', value: '可能由 Webhook 添加' }],
    signals: () => ['Webhook 超时或拒绝会返回创建错误', '审计 annotation 可记录 mutation webhook'],
    commands: () => ['kubectl get mutatingwebhookconfigurations', 'kubectl get pod <pod> -o yaml # 创建后对比最终对象'],
  },
  {
    id: 'schema-validation', lane: 'control', phase: '对象校验', component: 'API validation', title: '默认化与结构校验', short: 'defaulting · schema', podPhase: '—', condition: 'Pod 结构合法',
    description: ({ restartPolicy }) => `API Server 完成默认字段填充并验证 Pod API 约束；当前 restartPolicy 为 ${restartPolicy}。`,
    mechanism: '版本化对象被转换为内部 API 类型，执行 defaulting、字段校验和语义校验。例如容器名必须唯一、端口范围合法、字段组合不能冲突。',
    input: () => '经过 mutation 的版本化 Pod 对象',
    operations: () => ['应用 API 默认值', '转换为内部 core.Pod 类型', '执行 ValidatePodCreate 与字段级约束'],
    output: () => '通过内置 API 规则的内部 Pod 对象，或 HTTP 422 Invalid。',
    api: () => 'core validation.ValidatePodCreate',
    stateChanges: ({ restartPolicy, schedulerName }) => [{ path: 'spec.restartPolicy', value: restartPolicy }, { path: 'spec.schedulerName', value: schedulerName }, { path: 'spec.dnsPolicy', value: 'ClusterFirst' }],
    signals: () => ['失败响应：422 Invalid', 'kubectl 会显示具体 field path 与验证消息'],
    commands: ({ namespace }) => [`kubectl apply --dry-run=server -f pod.yaml -n ${namespace}`, 'kubectl explain pod.spec --recursive'],
  },
  {
    id: 'validating-admission', lane: 'control', phase: '准入控制', component: 'Policy / Webhook', title: '执行验证型准入', short: 'Validate · policy', podPhase: '—', condition: '集群策略已允许',
    description: () => 'ValidatingAdmissionPolicy、Pod Security Admission 与 ValidatingAdmissionWebhook 对最终对象执行不可变更的策略检查。',
    mechanism: '验证阶段只能允许或拒绝，不能再修改对象。策略常检查 privileged、hostPath、镜像来源、资源限制和组织合规要求。',
    input: () => '完成默认化与 mutation 的最终 Pod 对象',
    operations: () => ['执行 Pod Security Admission', '计算 ValidatingAdmissionPolicy 的 CEL 表达式', '调用匹配的 ValidatingAdmissionWebhook'],
    output: () => '准入允许，或带 status.reason/details 的拒绝响应。',
    api: () => 'AdmissionReview v1 · allowed=true',
    stateChanges: () => [{ path: 'admission.decision', value: 'allow' }, { path: 'persisted object', value: '仍未写入' }],
    signals: () => ['失败可能显示 violates PodSecurity 或 webhook denied', '准入拒绝不会创建 Pod，也不会产生 Pod Event'],
    commands: () => ['kubectl get validatingadmissionpolicies,validatingwebhookconfigurations', 'kubectl label namespace <ns> --list | grep pod-security'],
  },
  {
    id: 'persist', lane: 'control', phase: '持久化', component: 'kube-apiserver · etcd', title: '写入期望状态', short: 'storage · etcd txn', podPhase: 'Pending', condition: 'PodScheduled=False',
    description: ({ resource }) => `${resource} 被转换为存储版本并通过事务写入 etcd；API Server 返回 201 Created。`,
    mechanism: 'Storage 层分配 UID、creationTimestamp 和 resourceVersion，执行乐观并发控制，然后将对象编码为存储版本写入 etcd。watch cache 随后广播 ADDED 事件。',
    input: () => '已通过所有校验的内部 Pod 对象',
    operations: () => ['分配 UID 与 creationTimestamp', '转换并编码为 etcd 存储版本', '执行 etcd transaction 并更新 watch cache'],
    output: ({ resource }) => `etcd 中出现 ${resource}，API 客户端和 Informer 可通过 LIST/WATCH 观察到它。`,
    api: ({ namespace }) => `etcd Put /registry/pods/${namespace}/…`,
    stateChanges: () => [{ path: 'metadata.uid', value: '<generated-uid>' }, { path: 'metadata.resourceVersion', value: '<etcd-revision>' }, { path: 'status.phase', value: 'Pending' }],
    signals: () => ['API 响应：201 Created', 'audit.stage=ResponseComplete', 'kubectl get pod 可以看到 Pending'],
    commands: ({ name, namespace }) => [`kubectl get pod ${name} -n ${namespace} -o yaml`, `kubectl get pod ${name} -n ${namespace} -w`],
  },
  {
    id: 'scheduler-queue', lane: 'control', phase: '调度', component: 'kube-scheduler', title: '进入调度队列', short: 'Informer · activeQ', podPhase: 'Pending', condition: 'PodScheduled=False',
    description: ({ schedulerName }) => `Scheduler 的 Informer 收到未绑定 Pod，若 spec.schedulerName=${schedulerName} 与自身匹配，则加入调度队列。`,
    mechanism: 'SharedInformer 通过 WATCH 得到 ADDED 通知，本地缓存更新后，事件处理器检查 Pod 是否尚未设置 nodeName，再将其放入 activeQ。失败重试会进入 backoffQ 或 unschedulablePods。',
    input: () => 'WATCH ADDED：spec.nodeName 为空的 Pod',
    operations: () => ['Informer 更新本地 Pod cache', '检查 schedulerName 与是否已绑定', '按优先级与时间戳插入 activeQ'],
    output: () => '一个等待调度周期处理的 QueuedPodInfo。',
    api: () => 'WATCH /api/v1/pods?fieldSelector=spec.nodeName=',
    stateChanges: () => [{ path: 'scheduler.activeQ', value: '+1 Pod' }, { path: 'spec.nodeName', value: '仍为空' }],
    signals: () => ['scheduler_pending_pods metric 增加', '此内部入队动作通常没有 Kubernetes Event'],
    commands: ({ name, namespace }) => [`kubectl get pod ${name} -n ${namespace} -o jsonpath='{.spec.schedulerName}'`, 'kubectl get --raw /metrics | grep scheduler_pending_pods'],
  },
  {
    id: 'schedule-filter', lane: 'control', phase: '调度', component: 'Scheduling Framework', title: '预选并过滤节点', short: 'PreFilter · Filter', podPhase: 'Pending', condition: 'PodScheduled=False',
    description: ({ cpu, memory }) => `调度框架为 requests.cpu=${cpu}、requests.memory=${memory} 的 Pod 构建候选节点列表，并运行 Filter 插件。`,
    mechanism: 'PreFilter 预计算资源和约束；Filter 对每个节点运行 NodeResourcesFit、TaintToleration、NodeAffinity、VolumeBinding 等插件。任一 Unschedulable 状态都会淘汰该节点。',
    input: () => 'Pod、NodeInfo 快照、PVC/PV 与拓扑缓存',
    operations: () => ['计算 requests 与 Pod 调度约束', '并行运行 Filter 插件检查每个节点', '汇总 UnschedulableAndUnresolvable 原因'],
    output: () => '可行节点集合，或 FailedScheduling 并进入 unschedulablePods。',
    api: () => 'Scheduling Framework: PreFilter → Filter',
    stateChanges: () => [{ path: 'feasibleNodes', value: '[node-a, node-b]' }, { path: 'status.phase', value: 'Pending' }],
    signals: () => ['失败 Event：FailedScheduling', 'Pod 会保持 Pending 且 nodeName 为空'],
    commands: ({ name, namespace }) => [`kubectl describe pod ${name} -n ${namespace}`, 'kubectl get nodes -o custom-columns=NAME:.metadata.name,TAINTS:.spec.taints', 'kubectl describe node <node> | sed -n "/Allocated resources:/,/Events:/p"'],
  },
  {
    id: 'schedule-score', lane: 'control', phase: '调度', component: 'Scheduling Framework', title: '打分并选择节点', short: 'Score · Reserve · Permit', podPhase: 'Pending', condition: '候选 node-a',
    description: () => '调度器对可行节点运行 Score 插件，归一化后合并权重，选择最高分节点 node-a，并执行 Reserve、Permit 与 PreBind。',
    mechanism: 'NodeResourcesFit、ImageLocality、InterPodAffinity 等 Score 插件为节点评分。若并列则随机选择；Reserve 可预占资源，Permit 可等待外部批准，PreBind 可完成卷绑定。',
    input: () => '可行节点列表与各插件状态 CycleState',
    operations: () => ['运行 PreScore / Score / NormalizeScore', '按插件权重汇总节点总分', '执行 Reserve、Permit 与 PreBind 扩展点'],
    output: () => '调度结果：selectedNode=node-a。',
    api: () => 'Scheduling Framework: Score → Reserve → Permit → PreBind',
    stateChanges: () => [{ path: 'scheduler.selectedNode', value: 'node-a' }, { path: 'scheduler.cache.assumedPods', value: '+1 Pod' }],
    signals: () => ['scheduler_scheduling_attempt_duration_seconds', '调度器日志可展示插件耗时与评分'],
    commands: () => ['kubectl get --raw /metrics | grep scheduler_scheduling_attempt', 'kubectl logs -n kube-system -l component=kube-scheduler --tail=100'],
  },
  {
    id: 'bind', lane: 'control', phase: '调度', component: 'kube-scheduler → API Server', title: '绑定 Pod 到节点', short: 'Binding · nodeName', podPhase: 'Pending', condition: 'PodScheduled=True',
    description: ({ resource }) => `Scheduler 提交 Binding，将 ${resource} 的 spec.nodeName 设置为 node-a。`,
    mechanism: 'Bind 插件调用 pods/binding 子资源。API Server 通过原子更新写入 nodeName；scheduler cache 中的 assumed Pod 转为 confirmed。此后该 Pod 不会重新调度，除非被删除重建。',
    input: () => 'Pod UID、目标节点 node-a 与调度上下文',
    operations: () => ['构造 v1.Binding 对象', 'POST pods/binding 子资源', '更新 scheduler cache 并触发 Scheduled Event'],
    output: () => 'Pod 已绑定到 node-a，kubelet 将通过 WATCH 看到它。',
    api: ({ name, namespace }) => `POST /api/v1/namespaces/${namespace}/pods/${name}/binding`,
    stateChanges: () => [{ path: 'spec.nodeName', value: 'node-a' }, { path: 'status.conditions[PodScheduled]', value: 'True' }],
    signals: () => ['Normal Event：Scheduled', 'kubectl get pod -o wide 显示 NODE=node-a'],
    commands: ({ name, namespace }) => [`kubectl get pod ${name} -n ${namespace} -o wide`, `kubectl get pod ${name} -n ${namespace} -o jsonpath='{.spec.nodeName}'`],
    events: ({ resource }) => [{ type: 'Normal', reason: 'Scheduled', source: 'default-scheduler', message: `Successfully assigned ${resource} to node-a` }],
  },
  {
    id: 'kubelet-sync', lane: 'node', phase: '节点同步', component: 'kubelet · PodWorkers', title: 'Kubelet 接收期望状态', short: 'WATCH · syncPod', podPhase: 'Pending', condition: 'Initialized=False',
    description: () => 'node-a 上的 kubelet 从 API Server Watch 到分配给自己的 Pod，并由 PodWorkers 为其串行执行 syncPod。',
    mechanism: 'kubelet 的 config channel 合并 API Server、静态 Pod 等来源。PodWorkers 为每个 Pod UID 维持独立 worker，避免同一个 Pod 并发同步，并根据期望状态计算需要创建、更新或终止的资源。',
    input: () => 'spec.nodeName=node-a 的 PodSpec',
    operations: () => ['kubelet Reflector 更新本地 Pod store', 'PodWorkers 创建或唤醒 per-Pod worker', '生成 PodStatus 初始值并开始 syncPod'],
    output: () => '节点进入该 Pod 的调和循环。',
    api: () => 'WATCH pods?fieldSelector=spec.nodeName=node-a',
    stateChanges: () => [{ path: 'kubelet.podWorkers[uid]', value: 'syncing' }, { path: 'status.phase', value: 'Pending' }],
    signals: () => ['kubelet_pod_worker_duration_seconds', 'journalctl -u kubelet 可查看 syncPod 日志'],
    commands: ({ name, namespace }) => [`kubectl get pod ${name} -n ${namespace} -w`, 'journalctl -u kubelet -f'],
  },
  {
    id: 'volumes', lane: 'node', phase: '依赖准备', component: 'Volume Manager', title: '准备卷与投射数据', short: 'Secret · ConfigMap · CSI', podPhase: 'Pending', condition: 'Initialized=False',
    description: () => 'kubelet 等待所需 Secret、ConfigMap、PVC 与 CSI 挂载就绪，并为 projected/serviceAccount token 准备数据。',
    mechanism: 'DesiredStateOfWorldPopulator 从 PodSpec 收集 volumes，Reconciler 驱动 Attach/Mount。SecretManager 与 ConfigMapManager 获取对象，CSI 插件可能执行 NodeStageVolume 和 NodePublishVolume。',
    input: () => 'spec.volumes、volumeMounts、imagePullSecrets 与 ServiceAccount',
    operations: () => ['等待 PVC/PV 与 attach 操作完成', '调用 CSI 或内置 volume plugin 挂载', '写入 Secret、ConfigMap 与 projected token 内容'],
    output: () => 'Pod 需要的卷均可在容器目录中挂载。',
    api: () => 'CSI NodeStageVolume · NodePublishVolume',
    stateChanges: () => [{ path: 'kubelet.volumeManager', value: 'all volumes mounted' }, { path: 'status.phase', value: 'Pending' }],
    signals: () => ['失败可能出现 FailedMount / FailedAttachVolume', 'Pod 会停留 ContainerCreating'],
    commands: ({ name, namespace }) => [`kubectl describe pod ${name} -n ${namespace}`, `kubectl get pvc,secret,configmap -n ${namespace}`],
  },
  {
    id: 'sandbox', lane: 'node', phase: '运行环境', component: 'kubelet → CRI', title: '创建 Pod Sandbox', short: 'CRI · RunPodSandbox', podPhase: 'Pending', condition: 'PodReadyToStartContainers=False',
    description: () => 'kubelet 通过 CRI 请求 containerd 创建 Pod Sandbox；Sandbox 提供共享网络、IPC、UTS 等命名空间。',
    mechanism: 'kubeGenericRuntimeManager 构造 PodSandboxConfig，包含 metadata、DNS、Linux namespaces 和安全上下文。运行时创建 pause/infra container，并返回 sandboxID。',
    input: () => 'PodSandboxConfig、RuntimeClass 与安全上下文',
    operations: () => ['选择 RuntimeHandler', '调用 CRI RunPodSandbox', '创建 pause 容器及共享 namespaces'],
    output: () => '一个可承载 init/app 容器的 Pod Sandbox。',
    api: () => 'CRI RuntimeService.RunPodSandbox',
    stateChanges: () => [{ path: 'runtime.sandboxID', value: '<sandbox-id>' }, { path: 'status.conditions[PodReadyToStartContainers]', value: 'False → True（网络就绪后）' }],
    signals: () => ['失败可能出现 FailedCreatePodSandBox', 'crictl pods 可查看 Sandbox'],
    commands: ({ name }) => [`crictl pods --name ${name}`, 'journalctl -u containerd -f'],
  },
  {
    id: 'network', lane: 'node', phase: '运行环境', component: 'CRI → CNI', title: '配置 Pod 网络', short: 'CNI ADD · Pod IP', podPhase: 'Pending', condition: 'PodReadyToStartContainers=True',
    description: ({ port }) => `容器运行时调用 CNI 插件，为 Sandbox 创建网络接口、分配 Pod IP 和路由；容器声明端口 ${port || '未声明'}。`,
    mechanism: '运行时以 ADD 命令调用 CNI 配置链。插件可能创建 veth、接入 bridge/overlay、通过 IPAM 分配地址并设置路由。成功结果被写回 Sandbox 网络状态。',
    input: () => 'network namespace、CNI 配置、Pod UID 与 namespace/name',
    operations: () => ['创建 veth 并移动一端到 Pod netns', 'IPAM 分配 10.244.1.18', '配置路由、DNS 与网络策略基础'],
    output: () => 'Pod Sandbox 获得可用网络和 IP 10.244.1.18。',
    api: () => 'CNI command=ADD',
    stateChanges: () => [{ path: 'status.podIP', value: '10.244.1.18' }, { path: 'status.podIPs[0].ip', value: '10.244.1.18' }],
    signals: () => ['CNI 失败通常表现为 FailedCreatePodSandBox', 'ip link / CNI plugin logs 可查看底层结果'],
    commands: ({ name, namespace }) => [`kubectl get pod ${name} -n ${namespace} -o wide`, 'ip netns list', 'journalctl -u kubelet | grep -i cni'],
  },
  {
    id: 'image-pull', lane: 'node', phase: '镜像准备', component: 'Image Manager · CRI', title: '解析并拉取镜像', short: 'PullImage · unpack', podPhase: 'Pending', condition: 'Initialized=False',
    description: ({ image, imagePullPolicy }) => `kubelet 按 imagePullPolicy=${imagePullPolicy} 检查本地缓存，并通过 CRI 拉取 ${image}。`,
    mechanism: 'ImageManager 解析镜像名、凭证和 pull policy。需要拉取时，运行时从 Registry 获取 manifest 与 layers，校验 digest，存入 content store 并 unpack snapshot。拉取失败会指数退避。',
    input: ({ image }) => `image=${image}、imagePullSecrets 与节点凭证`,
    operations: () => ['解析 tag/digest 与 pull policy', '合并 imagePullSecrets、节点和 exec credential provider', 'CRI PullImage、校验 layers 并 unpack rootfs'],
    output: ({ image }) => `${image} 的可运行 snapshot 已在 node-a 上准备完成。`,
    api: () => 'CRI ImageService.PullImage',
    stateChanges: () => [{ path: 'status.containerStatuses[*].state', value: 'Waiting · ContainerCreating' }, { path: 'runtime.imageRef', value: 'sha256:<digest>' }],
    signals: () => ['Normal Events：Pulling、Pulled', '失败：ErrImagePull → ImagePullBackOff'],
    commands: ({ name, namespace }) => [`kubectl describe pod ${name} -n ${namespace}`, 'crictl images', 'crictl pull <image>'],
    events: ({ image }) => [{ type: 'Normal', reason: 'Pulling', source: 'kubelet/node-a', message: `Pulling image "${image}"` }, { type: 'Normal', reason: 'Pulled', source: 'kubelet/node-a', message: `Successfully pulled image "${image}"` }],
  },
  {
    id: 'init-containers', lane: 'node', phase: '容器初始化', component: 'kubelet · CRI', title: '顺序运行 Init Containers', short: 'init · sequential', podPhase: 'Pending', condition: 'Initialized=True',
    description: ({ initContainerCount }) => initContainerCount > 0 ? `当前 Pod 配置了 ${initContainerCount} 个 init container；kubelet 会按声明顺序逐个运行，全部成功后才创建业务容器。` : '当前清单没有 initContainers，因此 kubelet 直接将初始化阶段视为完成。',
    mechanism: '每个 init container 必须成功退出（exitCode=0）后才能进入下一个；它们可以共享 Pod 网络与卷，但不会与业务容器长期并行。失败时遵循 Pod restartPolicy 重试。',
    input: ({ initContainerCount }) => `spec.initContainers：${initContainerCount} 个`,
    operations: ({ initContainerCount }) => initContainerCount > 0 ? ['依次 Pull/Create/Start init container', '等待当前 init container Terminated', '记录 initContainerStatuses 并进入下一个'] : ['检测 initContainers 为空', '跳过 CRI CreateContainer 调用', '设置 Initialized condition'],
    output: ({ initContainerCount }) => initContainerCount > 0 ? '所有 init containers 成功退出。' : '初始化阶段无任务，立即完成。',
    api: ({ initContainerCount }) => initContainerCount > 0 ? 'CRI CreateContainer · StartContainer' : '无外部调用（跳过）',
    stateChanges: ({ initContainerCount }) => [{ path: 'status.initContainerStatuses', value: initContainerCount > 0 ? `${initContainerCount} 个 Terminated/Completed` : '[]' }, { path: 'status.conditions[Initialized]', value: 'True' }],
    signals: () => ['kubectl get pod 可能显示 Init:0/N、Init:Error 或 Init:CrashLoopBackOff', 'status.initContainerStatuses 保存退出码和原因'],
    commands: ({ name, namespace }) => [`kubectl get pod ${name} -n ${namespace} -o jsonpath='{.status.initContainerStatuses}'`, `kubectl logs ${name} -n ${namespace} -c <init-container>`],
  },
  {
    id: 'container-start', lane: 'node', phase: '容器启动', component: 'kubelet → containerd', title: '创建并启动业务容器', short: 'Create · Start · postStart', podPhase: 'Running', condition: 'ContainersReady=False',
    description: ({ primaryContainer }) => `kubelet 为业务容器 ${primaryContainer} 生成运行配置，挂载卷并通过 CRI 创建、启动进程。`,
    mechanism: '运行时基于镜像 snapshot 和 ContainerConfig 创建容器，配置 cgroups、namespaces、mounts、env、command 与 securityContext，然后 StartContainer。若定义 postStart hook，kubelet 随后执行。',
    input: ({ primaryContainer, image }) => `container=${primaryContainer}、image=${image} 与完整 PodSpec`,
    operations: () => ['展开 env/envFrom、command、resources 与 mounts', 'CRI CreateContainer 配置 cgroups 和 OCI spec', 'CRI StartContainer 并执行 postStart hook'],
    output: ({ primaryContainer }) => `${primaryContainer} 主进程已运行，Pod phase 进入 Running。`,
    api: () => 'CRI CreateContainer → StartContainer',
    stateChanges: ({ primaryContainer }) => [{ path: `status.containerStatuses[${primaryContainer}].state`, value: 'Running' }, { path: 'status.phase', value: 'Running' }, { path: 'status.conditions[ContainersReady]', value: 'False' }],
    signals: () => ['Normal Events：Created、Started', '失败退出会进入 CrashLoopBackOff 并增加 restartCount'],
    commands: ({ name, namespace, primaryContainer }) => [`kubectl logs ${name} -n ${namespace} -c ${primaryContainer}`, `kubectl logs ${name} -n ${namespace} -c ${primaryContainer} --previous`, `kubectl get pod ${name} -n ${namespace} -o jsonpath='{.status.containerStatuses}'`],
    events: ({ primaryContainer }) => [{ type: 'Normal', reason: 'Created', source: 'kubelet/node-a', message: `Created container ${primaryContainer}` }, { type: 'Normal', reason: 'Started', source: 'kubelet/node-a', message: `Started container ${primaryContainer}` }],
  },
  {
    id: 'probes-ready', lane: 'node', phase: '健康与服务', component: 'Probe Manager · Controllers', title: '探测健康并发布就绪', short: 'startup · readiness · Ready', podPhase: 'Running · Ready', condition: 'Ready=True',
    description: ({ hasReadinessProbe, resource }) => hasReadinessProbe ? `${resource} 的 readinessProbe 成功，kubelet 发布 Ready=True；EndpointSlice Controller 随后将 Pod 加入可用端点。` : `${resource} 未配置 readinessProbe，容器启动后被视为就绪；EndpointSlice Controller 可将其加入匹配 Service 的端点。`,
    mechanism: 'ProbeManager 按配置运行 startup/liveness/readiness probes。kubelet 通过 status 子资源更新 Conditions；EndpointSlice Controller watch 到 Ready=True 后更新 Service 后端。Running 只代表进程存在，Ready 才决定是否接流量。',
    input: ({ hasReadinessProbe }) => hasReadinessProbe ? 'readinessProbe 配置与探测结果 success' : '容器 Running 且无 readinessProbe',
    operations: () => ['运行 startupProbe（若配置）并解除 liveness/readiness 抑制', '周期运行 readinessProbe 并更新 ContainersReady', 'PATCH Pod status，EndpointSlice Controller 更新 ready endpoint'],
    output: () => 'Pod Ready=True，可被匹配的 Service 作为流量端点。',
    api: ({ name, namespace }) => `PATCH /api/v1/namespaces/${namespace}/pods/${name}/status`,
    stateChanges: () => [{ path: 'status.conditions[ContainersReady]', value: 'True' }, { path: 'status.conditions[Ready]', value: 'True' }, { path: 'EndpointSlice.endpoints[*].conditions.ready', value: 'true' }],
    signals: () => ['探针失败 Event：Warning Unhealthy', 'kubectl get endpointslice 可验证流量端点'],
    commands: ({ name, namespace }) => [`kubectl get pod ${name} -n ${namespace} -o jsonpath='{.status.conditions}'`, `kubectl describe pod ${name} -n ${namespace}`, `kubectl get endpointslice -n ${namespace} -o wide`],
  },
]

const defaultPod = {
  name: 'pod-scope', namespace: 'default', resource: 'default/pod-scope', primaryContainer: 'web', image: 'nginx:1.27', port: 80,
  cpu: '100m', memory: '64Mi', hasReadinessProbe: true, initContainerCount: 0, imagePullPolicy: 'IfNotPresent', restartPolicy: 'Always',
  schedulerName: 'default-scheduler', serviceAccountName: 'default',
}

function resolve(value, pod) {
  return typeof value === 'function' ? value(pod) : value
}

export function createLifecycleSteps(pod = defaultPod) {
  const context = { ...defaultPod, ...pod }
  return stepTemplates.map((template, index) => ({
    ...template,
    index,
    description: resolve(template.description, context),
    mechanism: resolve(template.mechanism, context),
    input: resolve(template.input, context),
    operations: resolve(template.operations, context),
    output: resolve(template.output, context),
    api: resolve(template.api, context),
    stateChanges: resolve(template.stateChanges, context),
    signals: resolve(template.signals, context),
    commands: resolve(template.commands, context),
    events: resolve(template.events || [], context),
  }))
}

export const steps = createLifecycleSteps()

export const failureModes = {
  none: null,
  unschedulable: { stepId: 'schedule-filter', title: 'FailedScheduling', podPhase: 'Pending', message: '0/3 nodes are available: 3 Insufficient cpu', hint: '检查 requests.cpu、节点可分配资源，以及 taints / affinity 约束。' },
  image: { stepId: 'image-pull', title: 'ImagePullBackOff', podPhase: 'Pending', message: 'pull access denied for demo/private-app:latest', hint: '检查镜像名称、Registry 凭证与 imagePullSecrets。' },
  crash: { stepId: 'container-start', title: 'CrashLoopBackOff', podPhase: 'Running', message: 'back-off restarting failed container web', hint: '查看 kubectl logs --previous，并检查 command、环境变量和依赖服务。' },
  probe: { stepId: 'probes-ready', title: 'Unhealthy', podPhase: 'Running · NotReady', message: 'Readiness probe failed: connection refused', hint: '确认探针端口、路径、initialDelaySeconds 与应用监听地址。' },
}

export const manifest = `apiVersion: v1
kind: Pod
metadata:
  name: pod-scope
  namespace: default
  labels:
    app: web
spec:
  containers:
    - name: web
      image: nginx:1.27-alpine
      ports:
        - containerPort: 80
      resources:
        requests:
          cpu: 100m
          memory: 64Mi
      readinessProbe:
        httpGet:
          path: /
          port: 80`

export function getPodPhase(step, status, failureInfo) {
  if (status === 'idle') return '—'
  if (status === 'failed') return failureInfo?.podPhase || step?.podPhase || 'Unknown'
  if (status === 'complete') return 'Running · Ready'
  return step?.podPhase || '—'
}

export const concepts = [
  { title: '期望状态', tag: 'Declarative', text: '提交 YAML 是在声明期望状态。控制器持续比较期望与现实，并推动二者收敛。' },
  { title: 'Pod Phase', tag: 'Status', text: 'Pending、Running、Succeeded、Failed 和 Unknown 是 Pod 的高层阶段，不等同于容器详细状态。' },
  { title: '容器状态', tag: 'ContainerStatus', text: 'Waiting、Running、Terminated 描述单个容器，reason 会进一步给出 ImagePullBackOff 等线索。' },
  { title: 'Conditions', tag: 'Ready', text: 'Scheduled、Initialized、ContainersReady、Ready 等条件说明 Pod 是否通过某一关键检查。' },
  { title: 'Probes', tag: 'Health', text: 'startupProbe 管启动，livenessProbe 管存活，readinessProbe 决定是否接收 Service 流量。' },
  { title: '重启策略', tag: 'RestartPolicy', text: 'Always、OnFailure、Never 决定 kubelet 在容器退出后是否重启容器，而不是重建 Pod。' },
]

export const diagnostics = [
  { id: 'pending', symptom: 'Pod 长时间 Pending', reasons: ['资源 requests 超出节点余量', 'taint / toleration 不匹配', 'nodeSelector 或 affinity 无可用节点', 'PVC 尚未绑定'], commands: ['kubectl describe pod <pod>', 'kubectl get events --sort-by=.lastTimestamp', 'kubectl describe node <node>'], focus: '先看 Events 中的 FailedScheduling 消息，它通常会直接列出无法调度的原因。' },
  { id: 'image', symptom: 'ImagePullBackOff', reasons: ['镜像名称或标签不存在', '私有仓库凭证缺失', '节点无法访问 Registry', '镜像拉取频率受限'], commands: ['kubectl describe pod <pod>', 'kubectl get secret', 'kubectl get pod <pod> -o jsonpath="{.spec.imagePullSecrets}"'], focus: '检查 Failed / BackOff 事件，并验证 imagePullSecrets 是否位于同一命名空间。' },
  { id: 'crash', symptom: 'CrashLoopBackOff', reasons: ['应用启动命令错误', '配置或环境变量缺失', '依赖服务不可达', 'livenessProbe 持续失败'], commands: ['kubectl logs <pod> --previous', 'kubectl describe pod <pod>', 'kubectl get pod <pod> -o yaml'], focus: '优先读取上一次崩溃的日志，并查看 lastState.terminated.exitCode。' },
  { id: 'not-ready', symptom: 'Running 但 NotReady', reasons: ['readinessProbe 路径或端口错误', '应用仍在预热', '容器只监听 localhost', '依赖尚未准备完成'], commands: ['kubectl describe pod <pod>', 'kubectl logs <pod>', 'kubectl exec <pod> -- wget -qO- localhost:<port>/<path>'], focus: 'Running 只代表进程已启动；确认 Ready condition 和探针失败事件。' },
]
