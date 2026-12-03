"""Electron 管理的本地 FastAPI 后台入口。"""

import socket
import sys
from os import read
from threading import Thread

import uvicorn

from ecmwf_downloader.application.container import AppContainer
from ecmwf_downloader.config import SettingsError, SettingsIOError
from ecmwf_downloader.infrastructure.secrets import SecretStoreError
from ecmwf_downloader.interfaces.http.app import create_app


def main() -> None:
    try:
        container = AppContainer()
    except (SettingsError, SettingsIOError, SecretStoreError) as error:
        print(f"ECMWF_BACKEND_ERROR {error}", flush=True)
        raise SystemExit(2) from None
    server = uvicorn.Server(uvicorn.Config(
        create_app(container, retry_worker_start=True),
        loop="asyncio",
        http="h11",
        ws="none",
        lifespan="on",
        access_log=False,
        timeout_graceful_shutdown=5,
    ))

    def stop_on_parent_exit() -> None:
        read(sys.stdin.fileno(), 1)
        server.should_exit = True

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        print(f"ECMWF_BACKEND_PORT {listener.getsockname()[1]}", flush=True)
        Thread(target=stop_on_parent_exit, daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
