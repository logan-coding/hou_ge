# Local Development Launcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace any verified old API and Vite instances and start both together with `python3 start.py`.

**Architecture:** Run the existing npm scripts from the repository root with the same environment and give each service its own process group. Before startup, verify the user, workspace and command of each listener on the development ports, then stop recognized old instances and wait for the ports to be released.

**Tech Stack:** Python 3.9+ standard library, POSIX process groups, `lsof`, `ps`, Node.js 24, npm workspaces.

---

### Task 1: Local development entry point

**Files:**
- Create: `start.py`
- Modify: `README.md`

- [x] **Verify the entry point is missing.** Run `python3 start.py --help` and expect a file-not-found error before implementation.
- [x] **Create `start.py` with the launcher below.**

```python
#!/usr/bin/env python3
"""Run the local API and Vite dev server together."""

import argparse
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parent
SERVICES = (("后端 API", "start:api"), ("前端 Vite", "dev:web"))


def npm_environment() -> dict[str, str]:
    env = os.environ.copy()
    path = env.get("PATH", os.defpath)
    major = (ROOT / ".nvmrc").read_text(encoding="utf-8").strip()
    nvm = Path(env.get("NVM_DIR") or Path.home() / ".nvm").expanduser()
    versions = (nvm / "versions" / "node").glob(f"v{major}.*")
    candidates = [path] + [
        f"{version / 'bin'}{os.pathsep}{path}"
        for version in sorted(versions, reverse=True)
    ]
    for candidate in candidates:
        if not shutil.which("npm", path=candidate):
            continue
        env["PATH"] = candidate
        try:
            result = subprocess.run(
                ["node", "--version"], cwd=ROOT, env=env,
                capture_output=True, text=True, timeout=5,
            )
        except (OSError, subprocess.TimeoutExpired):
            continue
        if result.returncode == 0 and result.stdout.strip().startswith(f"v{major}."):
            return env
    raise RuntimeError(f"需要 Node.js {major} 和 npm，请先执行 nvm install {major} && nvm use {major}。")


def signal_group(pid: int, sig: int) -> bool:
    try:
        os.killpg(pid, sig)
    except ProcessLookupError:
        return False
    return True


def stop_services(processes: list[subprocess.Popen]) -> None:
    for process in processes:
        signal_group(process.pid, signal.SIGTERM)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        for process in processes:
            process.poll()
        # npm may exit before its Node descendants.
        if not any(signal_group(process.pid, 0) for process in processes):
            return
        time.sleep(0.1)
    for process in processes:
        signal_group(process.pid, signal.SIGKILL)
    for process in processes:
        process.wait()


def main() -> int:
    argparse.ArgumentParser(description="同时启动本地后端 API 和 Vite 前端。").parse_args()
    if os.name != "posix":
        print("该脚本支持 macOS 和 Linux。", file=sys.stderr)
        return 1

    stop_signal = 0

    def request_stop(signum, _frame):
        nonlocal stop_signal
        stop_signal = stop_signal or signum

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, request_stop)

    processes = []
    try:
        env = npm_environment()
        print("正在启动后端 API 和 Vite 前端，按 Ctrl+C 同时停止。", flush=True)
        for name, script in SERVICES:
            if stop_signal:
                return 128 + stop_signal
            process = subprocess.Popen(
                ["npm", "run", script], cwd=ROOT, env=env,
                stdin=subprocess.DEVNULL, start_new_session=True,
            )
            processes.append((name, process))
        while not stop_signal:
            for name, process in processes:
                code = process.poll()
                if code is not None:
                    print(f"{name} 已退出（退出码 {code}）。", file=sys.stderr)
                    return 128 - code if code < 0 else code or 1
            time.sleep(0.1)
        return 128 + stop_signal
    except (OSError, RuntimeError) as error:
        print(f"启动失败：{error}", file=sys.stderr)
        return 1
    finally:
        if processes:
            stop_services([process for _, process in processes])
            print("本次启动的服务已停止。", flush=True)


if __name__ == "__main__":
    sys.exit(main())
```

- [x] **Replace the single-service instructions in `README.md` with:**

````markdown
**本地开发一键启动**（macOS / Linux，Python 3.9+）：首次先按运行指南安装依赖、填写接入配置并准备数据库。在项目根目录执行：

```bash
python3 start.py
```

脚本使用 Node.js 24（也会查找 nvm 已安装的版本），同时启动后端 API 和 Vite 前端。访问 `http://127.0.0.1:18173`；Vite 根据接入配置代理到 API（默认 `http://127.0.0.1:18317`）。按 Ctrl+C 同时停止；任一服务退出时也会停止另一项。本入口不启动 worker；若 API 已在运行且要保留，可只执行 `npm run dev:web`。
````

- [x] **Verify startup and shutdown.** Run `python3 start.py --help` and expect usage with exit code 0. With the configured database available and development ports free, run `python3 start.py`, verify `curl -fsS http://127.0.0.1:18173/` returns the frontend and `curl -fsS http://127.0.0.1:18173/api/health` returns `{"ok":true}`, then press Ctrl+C and verify both ports are released. To avoid interrupting an existing API, use a temporary `HOU_GE_CONFIG` with a free API port, test `/api/settings` without a token for HTTP 401 on both the API and its Vite proxy, and check the original listener is still running.
- [x] **Verify startup failure does not leave the other service running.** With a listener holding the temporary configuration's API port, run `python3 start.py` with that `HOU_GE_CONFIG`. Expect a nonzero exit, no Vite listener remaining, and the pre-existing listener still present. Repeat with a listener on port 18173 to verify the API shuts down. Run `git diff --check`.

Verified on macOS using the temporary configuration from a separate working directory. The frontend and proxy responded, SIGINT and SIGTERM released both ports, and both port-conflict cases preserved the existing listener.

### Task 2: Retire existing development servers before startup

**Files:**
- Modify: `start.py`
- Modify: `README.md`

- [x] **Reproduce the current conflict.** With a temporary `HOU_GE_CONFIG` using a free API port, start `npm run start:api` and `npm run dev:web`. Run `python3 start.py` with that same configuration. Before the change, Vite reports that port 18173 is in use and the old listeners remain.
- [x] **Add `WEB_PORT = 18173` beside `SERVICES` and insert these functions before `signal_group` in `start.py`.**

```python
def configured_api_port(env: dict[str, str]) -> int:
    try:
        result = subprocess.run(
            [
                "node", "--import", "tsx", "--input-type=module", "-e",
                'import { loadConfig } from "./apps/backend/src/config/load.ts";'
                "console.log(loadConfig().runtime.port);",
            ],
            cwd=ROOT, env=env, capture_output=True, text=True, check=True, timeout=10,
        )
        port = int(result.stdout)
    except (subprocess.SubprocessError, ValueError) as error:
        raise RuntimeError("无法读取 API 端口，请检查接入配置和 npm 依赖。") from error
    if not 1 <= port <= 65535 or port == WEB_PORT:
        raise RuntimeError(f"API 端口必须在 1–65535 之间，且不能与前端端口 {WEB_PORT} 相同。")
    return port


def listening_pids(port: int) -> list[int]:
    result = subprocess.run(
        ["lsof", "-nP", "-t", f"-iTCP:{port}", "-sTCP:LISTEN"],
        capture_output=True, text=True, timeout=5,
    )
    try:
        pids = sorted({int(pid) for pid in result.stdout.split()})
        # lsof exits with 1 and no output when no process is listening.
        if result.returncode in (0, 1) and not result.stderr and all(pid > 0 for pid in pids):
            return pids
    except ValueError:
        pass
    raise RuntimeError(f"无法检查端口 {port} 的监听进程。")


def is_project_listener(pid: int, workspace: str) -> bool:
    directory = ROOT / "apps" / workspace
    info = subprocess.run(
        ["lsof", "-nP", "-a", "-p", str(pid), "-d", "cwd", "-Fpcun"],
        capture_output=True, text=True, timeout=5,
    )
    expected = {"cnode", f"u{os.getuid()}", f"n{directory}"}
    if info.returncode != 0 or not expected.issubset(info.stdout.splitlines()):
        return False

    args = subprocess.run(
        ["ps", "-p", str(pid), "-ww", "-o", "args="],
        capture_output=True, text=True, timeout=5,
    )
    if args.returncode != 0:
        return False
    command = args.stdout.strip()
    if workspace == "backend":
        entry = Path("src/entrypoints/api.ts")
        return command.endswith(tuple(
            f"{loader} {target}"
            for loader in ("/tsx/dist/loader.mjs", " --import tsx")
            for target in (entry, f"./{entry}", directory / entry)
        ))

    for base in (ROOT, directory):
        for tool in (".bin/vite", "vite/bin/vite.js"):
            prefix, separator, rest = command.partition(f" {base / 'node_modules' / tool}")
            if separator and (not rest or rest.startswith(" ")) and Path(prefix).name == "node":
                return True
    return False


def running_project_services(env: dict[str, str]) -> dict[int, list[int]]:
    if shutil.which("lsof") is None:
        raise RuntimeError("需要 lsof 来检查并停止本项目的旧服务。")
    previous = {}
    for workspace, port in (("backend", configured_api_port(env)), ("web", WEB_PORT)):
        pids = listening_pids(port)
        for pid in pids:
            if not is_project_listener(pid, workspace):
                raise RuntimeError(
                    f"端口 {port} 被无法确认归属的进程占用（PID {pid}），不会停止该进程。"
                )
        if pids:
            previous[port] = pids
    return previous


def stop_previous_services(previous: dict[int, list[int]]) -> None:
    for port, pids in previous.items():
        for pid in pids:
            print(f"正在停止本项目旧服务（端口 {port}，PID {pid}）。", flush=True)
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass

    deadline = time.monotonic() + 10
    while (ports := [port for port in previous if listening_pids(port)]):
        if time.monotonic() >= deadline:
            raise RuntimeError(f"旧服务未释放端口 {', '.join(map(str, ports))}，请手动停止后重试。")
        time.sleep(0.2)
```

- [x] **Call the preflight and retirement code immediately after `env = npm_environment()` in `main()`.** Put both port checks before any signal; if validation fails, there is nothing to clean up.

```python
        previous = running_project_services(env)
        if stop_signal:
            return 128 + stop_signal
        stop_previous_services(previous)
```

Change the launcher's exception clause to `except (OSError, RuntimeError, subprocess.SubprocessError) as error:` so probe timeouts are reported as startup failures.

- [x] **Update the usage paragraphs in `README.md`.**

````markdown
**本地开发一键启动**（macOS / Linux，Python 3.9+，需要 `lsof`）：首次先按运行指南安装依赖、填写接入配置并准备数据库。在项目根目录执行：

```bash
python3 start.py
```

脚本使用 Node.js 24（也会查找 nvm 已安装的版本）。启动前会正常停止占用对应端口、且确认属于本项目的旧 API 和 Vite，等端口释放后再启动。若端口被无法确认归属的进程占用，脚本会报错，不会停止现有服务。

前端访问 `http://127.0.0.1:18173`；Vite 根据接入配置代理到 API（默认 `http://127.0.0.1:18317`）。按 Ctrl+C 同时停止；任一服务退出时也会停止另一项。本入口不启动 worker。若想保留已运行的 API、只启动前端，可执行 `npm run dev:web`。
````

- [x] **Repeat the startup test and check both PIDs change.** Run `lsof -nP -t -iTCP:18173 -sTCP:LISTEN` before and after. Check the API port with the same command and its configured number. Expect `python3 start.py` to stay running and the old npm commands to exit. Run a second launcher, expect the first to exit, and use Ctrl+C or SIGTERM on the second to verify both ports are freed.
- [x] **Verify unknown listeners are preserved.** While the temporary API is running, start `node -e 'require("node:net").createServer().listen(18173, "127.0.0.1")'` from `apps/web`. Start the launcher with the temporary API configuration. Expect nonzero exit and the same PID on both ports. Run `git diff --check`.

Verified replacement of standalone npm servers and servers managed by a previous launcher. A different Node server launched from `apps/web` was rejected without stopping either existing listener. The actual API on port 18317 was not affected by the smoke test.
