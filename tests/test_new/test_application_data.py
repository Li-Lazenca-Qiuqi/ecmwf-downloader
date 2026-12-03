import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from typer.testing import CliRunner

from ecmwf_downloader.application.container import AppContainer
from ecmwf_downloader.application.data_migration import migrate_application_data
from ecmwf_downloader.config import SettingsError, SettingsIOError, load_settings
from ecmwf_downloader.interfaces.cli.app import app


@pytest.mark.skipif(os.name != "nt", reason="Windows 默认应用数据目录")
def test_windows_default_cli_and_backend_share_local_appdata(tmp_path, monkeypatch):
    monkeypatch.delenv("ECMWF_WORKSPACE_DIR", raising=False)
    monkeypatch.delenv("ECMWF_DESKTOP_USER_DATA", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Local"))
    monkeypatch.setenv("APPDATA", str(tmp_path / "Roaming"))
    invocation_dir = tmp_path / "project"
    invocation_dir.mkdir()
    monkeypatch.chdir(invocation_dir)

    container = AppContainer()
    try:
        container.update_settings({"requests": {"poll_interval": 17}})
        result = CliRunner().invoke(app, ["config", "show", "--json"])
        assert result.exit_code == 0, result.output
        values = json.loads(result.output)
        assert Path(values["database_path"]) == tmp_path / "Local/ECMWF Downloader/data/ecmwf.sqlite3"
        assert values["requests"]["poll_interval"] == 17
        assert not (invocation_dir / "config").exists()
    finally:
        container.database.engine.dispose()


@pytest.mark.skipif(os.name != "nt", reason="Windows 旧桌面版工作区记录")
def test_old_roaming_workspace_is_not_replaced_by_empty_default_data(tmp_path, monkeypatch):
    monkeypatch.delenv("ECMWF_WORKSPACE_DIR", raising=False)
    monkeypatch.delenv("ECMWF_DESKTOP_USER_DATA", raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Local"))
    roaming = tmp_path / "Roaming"
    monkeypatch.setenv("APPDATA", str(roaming))
    legacy = tmp_path / "prior workspace"
    (legacy / "config").mkdir(parents=True)
    (legacy / "config/app.yaml").write_text("{}", encoding="utf-8")
    profile = roaming / "ECMWF Downloader"
    profile.mkdir(parents=True)
    (profile / "workspace-path.txt").write_text(str(legacy), encoding="utf-8")
    monkeypatch.chdir(tmp_path)

    with pytest.raises(SettingsError, match="migrate-data"):
        AppContainer()
    assert not (tmp_path / "Local/ECMWF Downloader/config/app.yaml").exists()


def test_cli_imports_legacy_settings_credentials_and_committed_wal(tmp_path, monkeypatch):
    source = tmp_path / "old project"
    destination = tmp_path / "application data"
    (source / "config").mkdir(parents=True)
    (source / "records").mkdir()
    destination.mkdir()
    monkeypatch.setenv("ECMWF_WORKSPACE_DIR", str(destination))
    old_app = source / "config/app.yaml"
    old_app.write_text("config_dir: config\ndatabase_path: records/old.sqlite3\nrequests:\n  poll_interval: 19\n", encoding="utf-8")
    raw_credentials = b"version: 1\naccounts: []\nai:\n  api_key: synthetic-key\n"
    (source / "config/secrets.yaml").write_bytes(raw_credentials)
    old_database = source / "records/old.sqlite3"

    with closing(sqlite3.connect(old_database)) as writer:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("CREATE TABLE fixture (name text)")
        writer.execute("INSERT INTO fixture VALUES ('prior request')")
        writer.execute("CREATE TABLE scheduler_leases (expires_at text)")
        writer.execute("INSERT INTO scheduler_leases VALUES (datetime('now', '+1 day'))")
        writer.commit()
        with pytest.raises(SettingsError, match="后台仍在运行"):
            migrate_application_data(source, destination)
        assert not (destination / "data/ecmwf.sqlite3").exists()
        writer.execute("DROP TABLE scheduler_leases")
        writer.commit()
        assert old_database.with_name("old.sqlite3-wal").stat().st_size > 0
        result = CliRunner().invoke(app, ["migrate-data", "--from", str(source)])
        assert result.exit_code == 0, result.output
        assert "synthetic-key" not in result.output

    container = AppContainer()
    try:
        assert container.settings.requests.poll_interval == 19
        assert container.settings.database_path == destination / "data/ecmwf.sqlite3"
        assert (destination / "config/secrets.yaml").read_bytes() == raw_credentials
        with closing(sqlite3.connect(container.settings.database_path)) as connection:
            assert connection.execute("SELECT name FROM fixture").fetchall() == [("prior request",)]
        assert "records/old.sqlite3" in old_app.read_text(encoding="utf-8")
        assert (source / "config/secrets.yaml").read_bytes() == raw_credentials
        with pytest.raises(SettingsError, match="已有数据"):
            migrate_application_data(source, destination)
    finally:
        container.database.engine.dispose()


def test_interrupted_import_blocks_startup_and_can_resume(tmp_path, monkeypatch):
    source = tmp_path / "legacy"
    destination = tmp_path / "destination"
    (source / "config").mkdir(parents=True)
    (source / "data").mkdir()
    destination.mkdir()
    (source / "config/app.yaml").write_text("{}", encoding="utf-8")
    invalid = source / "config/secrets.yaml"
    invalid.write_text("api_key: [unterminated-test-secret", encoding="utf-8")
    database = source / "data/ecmwf.sqlite3"
    with closing(sqlite3.connect(database)) as connection:
        connection.execute("CREATE TABLE fixture (name text)")
    monkeypatch.setenv("ECMWF_WORKSPACE_DIR", str(destination))

    invalid_import = CliRunner().invoke(app, ["migrate-data", "--from", str(source)])
    assert invalid_import.exit_code == 2
    assert "凭据文件" in invalid_import.output
    assert "unterminated-test-secret" not in invalid_import.output
    assert not (destination / "config/migration.json").exists()
    invalid.write_text("accounts: synthetic-not-a-list", encoding="utf-8")
    invalid_accounts = CliRunner().invoke(app, ["migrate-data", "--from", str(source)])
    assert invalid_accounts.exit_code == 2
    assert "synthetic-not-a-list" not in invalid_accounts.output
    assert not (destination / "config/migration-pending.json").exists()
    invalid.write_text("{}", encoding="utf-8")

    config_dir = destination / "config"
    app_config = config_dir / "app.yaml"
    pending = config_dir / "migration-pending.json"
    replace_path = Path.replace
    path_exists = Path.exists
    migration_started = False

    def interrupt_final_rename(path, target):
        if path == pending:
            raise OSError("interrupted before committing the migration")
        return replace_path(path, target)

    def start_migration_after_first_probe(path):
        nonlocal migration_started
        exists = path_exists(path)
        if not migration_started and path in (app_config, pending):
            migration_started = True
            with pytest.raises(SettingsIOError):
                migrate_application_data(source, destination)
        return exists

    with monkeypatch.context() as patch:
        patch.setattr(Path, "replace", interrupt_final_rename)
        patch.setattr(Path, "exists", start_migration_after_first_probe)
        with pytest.raises(SettingsError, match="未导入完成"):
            load_settings(config_dir, base_dir=destination)
    assert app_config.is_file()
    assert (destination / "data/ecmwf.sqlite3").exists()
    with pytest.raises(SettingsError, match="未导入完成"):
        AppContainer()
    with pytest.raises(SettingsError, match="上次迁移的来源"):
        migrate_application_data(tmp_path / "different", destination)
    migrate_application_data(source, destination)
    container = AppContainer()
    container.database.engine.dispose()
    with closing(sqlite3.connect(container.settings.database_path)) as connection:
        connection.execute("INSERT INTO fixture VALUES ('new record after migration')")
        connection.commit()
    finalized_config = destination / "config/app.yaml"
    finalized_config.rename(finalized_config.with_suffix(".backup"))
    with pytest.raises(SettingsError, match="已有数据"):
        migrate_application_data(source, destination)
    with pytest.raises(SettingsError, match="设置文件缺失"):
        AppContainer()
    with closing(sqlite3.connect(container.settings.database_path)) as connection:
        assert connection.execute("SELECT name FROM fixture").fetchall() == [("new record after migration",)]
