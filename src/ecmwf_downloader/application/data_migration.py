"""将旧工作区的一致性快照导入应用数据目录。"""

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from ecmwf_downloader.config import (
    DATA_MIGRATION_FILE, PENDING_DATA_MIGRATION_FILE,
    SettingsError, SettingsIOError, read_app_config, validate_app_config,
)
from ecmwf_downloader.infrastructure.secrets import parse_secrets
from ecmwf_downloader.infrastructure.yaml_file import atomic_write_bytes, atomic_write_yaml, file_write_lock


def migrate_application_data(source: Path, destination: Path) -> None:
    source = source.resolve()
    destination = destination.resolve()
    if source == destination:
        raise SettingsError("源目录与应用数据目录相同。")

    previous_config = source / "config" / "app.yaml"
    config_path = destination / "config" / "app.yaml"
    secret_path = config_path.with_name("secrets.yaml")
    migration_path = config_path.with_name(DATA_MIGRATION_FILE)
    pending_path = config_path.with_name(PENDING_DATA_MIGRATION_FILE)
    database_path = destination / "data" / "ecmwf.sqlite3"
    database_sidecars = [database_path.with_name(database_path.name + suffix)
                         for suffix in ("-wal", "-shm", "-journal")]
    try:
        # 与普通启动共用配置写锁，最后以原子重命名提交导入结果。
        with file_write_lock(config_path):
            if migration_path.exists() or any(path.exists() for path in database_sidecars):
                raise SettingsError("应用数据目录已有数据。请核对现有数据，迁移不会覆盖它们。")
            marker = {"source": str(source)}
            if pending_path.exists():
                try:
                    recorded = json.loads(pending_path.read_bytes())
                except (UnicodeError, json.JSONDecodeError):
                    raise SettingsError("上次迁移的记录无法读取，请先核对目标数据。") from None
                if recorded != marker:
                    raise SettingsError("请使用上次迁移的来源目录重试。")
            elif any(path.exists() for path in (config_path, secret_path, database_path)):
                raise SettingsError("应用数据目录已有数据。请核对现有数据，迁移不会覆盖它们。")

            data = read_app_config(previous_config)
            previous = validate_app_config(data, base_dir=source)
            previous_secret = previous.config_dir / "secrets.yaml"
            credentials = previous_secret.read_bytes() if previous_secret.is_file() else None
            if credentials is not None:
                parse_secrets(credentials)
            data.update(config_dir="config", database_path="data/ecmwf.sqlite3")
            database_path.parent.mkdir(parents=True, exist_ok=True)

            with TemporaryDirectory(prefix=".migration-", dir=database_path.parent) as staging:
                snapshot = Path(staging) / "ecmwf.sqlite3"
                with (closing(sqlite3.connect(previous.database_path.resolve().as_uri() + "?mode=ro", uri=True)) as old,
                      closing(sqlite3.connect(snapshot)) as new):
                    lease_table = old.execute("SELECT 1 FROM sqlite_master WHERE name='scheduler_leases'").fetchone()
                    if lease_table and old.execute(
                        "SELECT 1 FROM scheduler_leases WHERE julianday(expires_at) > julianday('now') LIMIT 1"
                    ).fetchone():
                        raise SettingsError("旧工作区的后台仍在运行。请停止它后再迁移。")
                    old.backup(new)
                    if new.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                        raise SettingsError("旧 SQLite 数据库未通过完整性检查。")

                atomic_write_bytes(pending_path, json.dumps(marker).encode("utf-8"))
                snapshot.replace(database_path)
                if credentials is None:
                    secret_path.unlink(missing_ok=True)
                else:
                    atomic_write_bytes(secret_path, credentials)
                atomic_write_yaml(config_path, data)
                pending_path.replace(migration_path)
    except (OSError, sqlite3.Error):
        raise SettingsIOError("无法迁移应用数据，请检查源数据库、目录权限和磁盘空间。") from None
