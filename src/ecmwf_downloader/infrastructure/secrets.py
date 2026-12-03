"""Permission-checked YAML secret storage for local-only deployments."""

from __future__ import annotations

import copy
import os
from pathlib import Path
from typing import Any, Optional

import yaml

from ecmwf_downloader.infrastructure.yaml_file import atomic_write_yaml, file_write_lock


class SecretStoreError(RuntimeError):
    pass


def parse_secrets(content: bytes) -> dict[str, Any]:
    try:
        data = yaml.safe_load(content.decode("utf-8")) or {}
    except (UnicodeError, yaml.YAMLError):
        raise SecretStoreError("无法读取凭据文件，请检查格式和权限。") from None
    if not isinstance(data, dict):
        raise SecretStoreError("凭据文件必须是 YAML 对象。")
    data.setdefault("version", 1)
    data.setdefault("accounts", [])
    data.setdefault("ai", {})
    if not isinstance(data["accounts"], list) or not all(isinstance(account, dict) for account in data["accounts"]):
        raise SecretStoreError("凭据中的账号需要保存为对象列表。")
    if not isinstance(data["ai"], dict):
        raise SecretStoreError("AI 凭据需要保存为 YAML 对象。")
    return data


class SecretStore:
    """Store CDS and AI credentials in a separate 0600 YAML file.

    The lock is a sibling file so an atomic ``os.replace`` cannot invalidate
    another process' lock while the Web process and CLI edit accounts.
    """

    def __init__(self, path: Path):
        self.path = Path(path)
        self.lock_path = self.path.with_name(self.path.name + ".lock")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            with file_write_lock(self.path):
                self._ensure_permissions()
                if not self.path.exists():
                    self._atomic_write({"version": 1, "accounts": [], "ai": {}})
        except OSError:
            raise SecretStoreError("无法初始化凭据文件，请检查权限。") from None

    def _ensure_permissions(self) -> None:
        try:
            os.chmod(self.lock_path, 0o600)
            if self.path.exists():
                os.chmod(self.path, 0o600)
        except OSError:
            # Windows development environments may not support POSIX modes.
            pass

    def _read_unlocked(self) -> dict[str, Any]:
        try:
            content = self.path.read_bytes()
        except FileNotFoundError:
            content = b""
        except OSError:
            raise SecretStoreError("无法读取凭据文件，请检查格式和权限。") from None
        return parse_secrets(content)

    def _atomic_write(self, data: dict[str, Any]) -> None:
        try:
            atomic_write_yaml(self.path, data)
        except (OSError, yaml.YAMLError):
            raise SecretStoreError("无法保存凭据文件，请检查权限与磁盘空间。") from None
        self._ensure_permissions()

    def _update(self, callback) -> None:
        try:
            with file_write_lock(self.path):
                data = self._read_unlocked()
                callback(data)
                self._atomic_write(data)
        except OSError:
            raise SecretStoreError("无法保存凭据文件，请检查权限与磁盘空间。") from None

    def snapshot(self) -> dict[str, Any]:
        try:
            with file_write_lock(self.path):
                return copy.deepcopy(self._read_unlocked())
        except OSError:
            raise SecretStoreError("无法读取凭据文件，请检查权限。") from None

    def accounts(self, include_keys: bool = False) -> list[dict[str, Any]]:
        accounts = self.snapshot().get("accounts", [])
        if include_keys:
            return accounts
        return [{key: value for key, value in item.items() if key != "key"} for item in accounts]

    def get_account(self, account_id: str) -> Optional[dict[str, Any]]:
        for account in self.accounts(include_keys=True):
            if account.get("id") == account_id:
                return account
        return None

    def upsert_account(self, account: dict[str, Any]) -> None:
        required = {"id", "email", "key"}
        missing = required - account.keys()
        if missing:
            raise ValueError(f"账号缺少字段: {', '.join(sorted(missing))}")

        def update(data: dict[str, Any]) -> None:
            accounts = data.setdefault("accounts", [])
            for index, existing in enumerate(accounts):
                if existing.get("id") == account["id"]:
                    accounts[index] = {**existing, **account}
                    break
            else:
                accounts.append(account)

        self._update(update)

    def delete_account(self, account_id: str) -> bool:
        removed = False

        def update(data: dict[str, Any]) -> None:
            nonlocal removed
            accounts = data.setdefault("accounts", [])
            kept = [item for item in accounts if item.get("id") != account_id]
            removed = len(kept) != len(accounts)
            data["accounts"] = kept

        self._update(update)
        return removed

    def ai_config(self) -> dict[str, Any]:
        data = self.snapshot().get("ai", {})
        return dict(data) if isinstance(data, dict) else {}

    def update_ai(self, values: dict[str, Any]) -> None:
        def update(data: dict[str, Any]) -> None:
            data["ai"] = {**data.get("ai", {}), **values}

        self._update(update)
