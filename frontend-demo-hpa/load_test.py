#!/usr/bin/env python3
"""nginx HPA 实验压测脚本（仅依赖标准库）

用法:
    python3 load_test.py                          # 默认: 200 并发, 压 3 分钟
    python3 load_test.py -c 500 -t 300            # 自定义并发数/时长(秒)

说明:
    OrbStack 本地集群的 ClusterIP 可从宿主机直接访问, 无需 port-forward。
    查看 Service IP: kubectl get svc nginx-static-svc
"""
import argparse
import threading
import time
import urllib.request
import urllib.error
from collections import deque


class Stats:
    def __init__(self):
        self.lock = threading.Lock()
        self.ok = 0
        self.err = 0
        self.bytes_recv = 0
        self.latencies = deque(maxlen=10000)

    def record(self, ok, latency, nbytes):
        with self.lock:
            if ok:
                self.ok += 1
                self.bytes_recv += nbytes
                self.latencies.append(latency)
            else:
                self.err += 1

    def snapshot(self):
        with self.lock:
            lat = list(self.latencies)
            return self.ok, self.err, self.bytes_recv, lat


def worker(url, deadline, stats):
    while time.time() < deadline:
        start = time.time()
        try:
            with urllib.request.urlopen(url, timeout=10) as resp:
                data = resp.read()
            stats.record(True, time.time() - start, len(data))
        except Exception:
            stats.record(False, 0, 0)


def main():
    parser = argparse.ArgumentParser(description="nginx HPA 压测脚本")
    parser.add_argument("-u", "--url", default="http://192.168.194.151/big.bin",
                        help="默认直连 Service ClusterIP (kubectl get svc nginx-static-svc)")
    parser.add_argument("-c", "--concurrency", type=int, default=200)
    parser.add_argument("-t", "--duration", type=int, default=180, help="压测时长(秒)")
    args = parser.parse_args()

    stats = Stats()
    deadline = time.time() + args.duration
    threads = [
        threading.Thread(target=worker, args=(args.url, deadline, stats), daemon=True)
        for _ in range(args.concurrency)
    ]

    print(f"压测目标: {args.url}")
    print(f"并发: {args.concurrency}  时长: {args.duration}s")
    print(f"{'时间':>6} {'总请求':>8} {'RPS':>8} {'错误':>6} {'平均延迟':>10} {'吞吐':>10}")
    print("-" * 60)

    started = time.time()
    for t in threads:
        t.start()

    last_ok, last_bytes, last_time = 0, 0, started
    while time.time() < deadline:
        time.sleep(5)
        ok, err, nbytes, lat = stats.snapshot()
        now = time.time()
        interval = now - last_time
        rps = (ok - last_ok) / interval
        throughput = (nbytes - last_bytes) / interval / 1024 / 1024
        avg_lat = sum(lat) / len(lat) * 1000 if lat else 0
        print(f"{now - started:5.0f}s {ok:8d} {rps:8.1f} {err:6d} {avg_lat:8.1f}ms {throughput:8.1f}MB/s")
        last_ok, last_bytes, last_time = ok, nbytes, now

    for t in threads:
        t.join(timeout=2)

    ok, err, nbytes, lat = stats.snapshot()
    total = time.time() - started
    print("-" * 60)
    print(f"完成: {ok} 成功 / {err} 失败, 平均 RPS {ok / total:.1f}, "
          f"总传输 {nbytes / 1024 / 1024:.1f}MB")


if __name__ == "__main__":
    main()
