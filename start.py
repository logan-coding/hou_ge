#!/usr/bin/env python3
"""Run the local API and Vite dev server together."""

import argparse
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time
from typing import Optional


ROOT = Path(__file__).resolve().parent
WEB_PORT = 18173  # Keep in sync with apps/web/vite.config.ts.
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


def apply_local_development_options(env: dict[str, str], path: Optional[Path] = None) -> None:
    # An explicit configuration or feature setting always wins over the
    # preference for the default local development configuration.
    if "HOU_GE_CONFIG" in env or "HOU_GE_ENABLE_REQUIREMENTS" in env:
        return
    path = path or ROOT / "config" / "start.local.json"
    try:
        options = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise RuntimeError("无法读取本地启动配置，请检查 config/start.local.json。") from error
    if (not isinstance(options, dict) or set(options) != {"enableLegacyRequirements"}
            or not isinstance(options["enableLegacyRequirements"], bool)):
        raise RuntimeError("本地启动配置只接受布尔值 enableLegacyRequirements。")
    if options["enableLegacyRequirements"]:
        env["HOU_GE_ENABLE_REQUIREMENTS"] = "1"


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
    argparse.ArgumentParser(description="停止旧实例后，启动本地后端 API 和 Vite 前端。").parse_args()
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
        apply_local_development_options(env)
        previous = running_project_services(env)
        if stop_signal:
            return 128 + stop_signal
        stop_previous_services(previous)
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
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"启动失败：{error}", file=sys.stderr)
        return 1
    finally:
        if processes:
            stop_services([process for _, process in processes])
            print("本次启动的服务已停止。", flush=True)


if __name__ == "__main__":
    sys.exit(main())
