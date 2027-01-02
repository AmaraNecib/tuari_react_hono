#!/usr/bin/env python3
"""Disposable hosted Linux fixture only. Never modify an existing ancestor ACL."""
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time
import uuid

PREFIX = "/tuari-acl-"
PATTERN = re.compile(r"/tuari-acl-[0-9a-f]{32}\Z")


def require_ci():
    if not (os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("RUNNER_OS") == "Linux"
            and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
            and os.getuid() != 0):
        raise RuntimeError("requires disposable hosted Linux and a nonroot fixture owner")


def sudo(command, *args):
    subprocess.run(["sudo", "-n", command, *args], check=True, timeout=5)


def checked_path(value):
    if not PATTERN.fullmatch(value) or Path(value).parent != Path("/"):
        raise RuntimeError("refuse unexpected fixture root")
    return value


def setup():
    require_ci()
    path = checked_path(PREFIX + uuid.uuid4().hex)
    if os.path.lexists(path):
        raise RuntimeError("refuse existing fixture root")
    # No -p, chmod, inherited-ACL removal or recursive ownership operation.
    sudo("/usr/bin/mkdir", "--mode=0700", "--", path)
    created = os.lstat(path)
    if not stat.S_ISDIR(created.st_mode) or created.st_uid != 0 or stat.S_IMODE(created.st_mode) != 0o700 or os.path.ismount(path):
        raise RuntimeError("new root-owned fixture prerequisite failed")
    sudo("/usr/bin/chown", f"{os.getuid()}:{os.getgid()}", "--", path)
    info = os.lstat(path)
    if (info.st_dev, info.st_ino) != (created.st_dev, created.st_ino):
        raise RuntimeError("fixture identity changed during ownership transfer")
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise RuntimeError("new fixture ownership/mode prerequisite failed")
    if os.path.ismount(path):
        raise RuntimeError("fixture must not be a mount point")
    state = Path(os.environ["RUNNER_TEMP"]) / ("tuari-acl-state-" + uuid.uuid4().hex + ".json")
    fd = os.open(state, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as output:
        json.dump({"path": path, "device": info.st_dev, "inode": info.st_ino,
                   "uid": os.getuid(), "gid": os.getgid()}, output)
        output.flush()
        os.fsync(output.fileno())
    with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as env:
        env.write(f"TUARI_LINUX_ACL_FIXTURE_BASE={path}\nTUARI_LINUX_ACL_FIXTURE_STATE={state}\n")
    print("LINUX_ACL_FIXTURE_PROVISIONED private unique root; production admission still required")


def cleanup():
    require_ci()
    state = Path(os.environ["TUARI_LINUX_ACL_FIXTURE_STATE"])
    if state.parent != Path(os.environ["RUNNER_TEMP"]) or not re.fullmatch(r"tuari-acl-state-[0-9a-f]{32}\.json", state.name):
        raise RuntimeError("refuse unexpected fixture record")
    fd = os.open(state, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "r", encoding="utf-8") as record:
        info = os.fstat(record.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
            raise RuntimeError("unsafe fixture record")
        text = record.read(4097)
        if len(text) > 4096:
            raise RuntimeError("fixture record over budget")
        saved = json.loads(text)
    path = checked_path(saved["path"])
    if os.environ.get("TUARI_LINUX_ACL_FIXTURE_BASE") != path:
        raise RuntimeError("fixture environment and record disagree")
    root = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        def check_root():
            current = os.lstat(path)
            opened = os.fstat(root)
            expected = (saved["device"], saved["inode"], saved["uid"], saved["gid"])
            if (current.st_dev, current.st_ino, current.st_uid, current.st_gid) != expected or (opened.st_dev, opened.st_ino) != expected[:2]:
                raise RuntimeError("fixture identity changed")
            if current.st_uid != os.getuid() or stat.S_IMODE(current.st_mode) != 0o700 or not stat.S_ISDIR(current.st_mode) or os.path.ismount(path):
                raise RuntimeError("unsafe fixture cleanup root")
        check_root()
        # Bind mounts can retain st_dev. Reject every recorded mount at or
        # below the fixture as well as ordinary cross-device descendants.
        with open("/proc/self/mountinfo", "r", encoding="utf-8") as mounts:
            for line in mounts:
                fields = line.split()
                if len(fields) > 4 and (fields[4] == path or fields[4].startswith(path + "/")):
                    raise RuntimeError("refuse mounted fixture subtree")
        deadline = time.monotonic() + 5
        remaining = [10000]

        def empty(directory, depth=0):
            if depth > 64:
                raise RuntimeError("fixture cleanup depth exceeded")
            for name in os.listdir(directory):
                remaining[0] -= 1
                if remaining[0] < 0 or time.monotonic() > deadline:
                    raise RuntimeError("fixture cleanup budget exceeded")
                item = os.stat(name, dir_fd=directory, follow_symlinks=False)
                if item.st_uid != os.getuid() or item.st_dev != saved["device"]:
                    raise RuntimeError("refuse foreign owner or mounted descendant")
                if stat.S_ISDIR(item.st_mode):
                    child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
                    try:
                        opened = os.fstat(child)
                        if (opened.st_dev, opened.st_ino) != (item.st_dev, item.st_ino):
                            raise RuntimeError("descendant identity changed")
                        empty(child, depth + 1)
                    finally:
                        os.close(child)
                    os.rmdir(name, dir_fd=directory)
                else:
                    # Unlink only within this owned directory, never follow links.
                    os.unlink(name, dir_fd=directory)
        empty(root)
        check_root()
        if os.listdir(root):
            raise RuntimeError("fixture root must be empty before final removal")
        # Parent explicitly authorized only this exact identity-checked empty
        # root removal. Never sudo recursive delete or broaden permissions.
        sudo("/usr/bin/rmdir", "--", path)
    finally:
        os.close(root)
    print("LINUX_ACL_FIXTURE_CLEANED unique owned tree only; record retained")


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["setup"]:
            setup()
        elif sys.argv[1:] == ["cleanup"]:
            cleanup()
        else:
            raise RuntimeError("expected setup or cleanup")
    except Exception as error:
        # No fixture path, environment, ACL or application contents in output.
        print(f"LINUX_ACL_FIXTURE_FAILED {type(error).__name__}; retain owned fixture/record for runner disposal", file=sys.stderr)
        sys.exit(1)
