"""Check this machine's readiness to install and run the platform: `make doctor`.

Standard library only, so it runs before `make setup` (and `make setup` runs its
installation checks first, with --preflight).  Each check prints PASS, WARN, FAIL or SKIP
with what to do; the exit status is 1 if any check failed.

    python3 scripts/doctor.py              # everything
    python3 scripts/doctor.py --preflight  # only what `make setup` needs
"""

from __future__ import annotations

import argparse
import os
import platform
import re
import shutil
import socket
import stat
import subprocess
import sys
import sysconfig
from dataclasses import dataclass
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SUPPORTED_PYTHON = ((3, 11), (3, 12), (3, 13))
SUPPORTED_NODE = (20, 22)
PORTS = {1433: "SQL Server", 4000: "API", 8080: "web app", 8081: "Airflow"}
# pymssql publishes wheels for these platforms only (checked against PyPI for 2.4.8):
# macOS 15 or later (arm64 and x86_64), Linux with glibc 2.28 or later (x86_64 and aarch64),
# and Windows x64.  Anywhere else pip compiles it, which needs FreeTDS headers and a compiler.
PYMSSQL_MACOS_WHEEL_MIN = 15
PYMSSQL_GLIBC_WHEEL_MIN = (2, 28)


@dataclass
class Result:
    status: str  # PASS, WARN, FAIL, SKIP
    name: str
    detail: str
    fix: str = ""


def _run(cmd: list[str], timeout: float = 20) -> tuple[int, str]:
    try:
        # Fixed commands (docker, node, brew, ...), never user input.
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)  # noqa: S603
    except (FileNotFoundError, PermissionError):
        return 127, ""
    except subprocess.TimeoutExpired:
        return 124, ""
    return proc.returncode, (proc.stdout + proc.stderr).strip()


def _version(text: str) -> tuple[int, ...]:
    m = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?", text)
    return tuple(int(g) for g in m.groups() if g is not None) if m else ()


# ---------------------------------------------------------------- platform facts
def macos_version() -> tuple[int, ...]:
    return _version(platform.mac_ver()[0]) if sys.platform == "darwin" else ()


def glibc_version() -> tuple[int, ...]:
    name, version = platform.libc_ver()
    return _version(version) if name == "glibc" else ()


def pymssql_wheel_available() -> bool:
    machine = platform.machine().lower()
    if sys.platform == "darwin":
        major = (macos_version() or (0,))[0]
        return major >= PYMSSQL_MACOS_WHEEL_MIN and machine in ("arm64", "x86_64")
    if sys.platform.startswith("linux"):
        return glibc_version() >= PYMSSQL_GLIBC_WHEEL_MIN and machine in ("x86_64", "amd64", "aarch64", "arm64")
    if sys.platform == "win32":
        return machine in ("amd64", "x86_64")
    return False


def find_compiler() -> str | None:
    if sys.platform == "darwin" and _run(["xcode-select", "-p"])[0] != 0:
        return None  # the compiler shims exist but fail without the Command Line Tools
    cc = (sysconfig.get_config_var("CC") or "cc").split()[0]
    return shutil.which(cc) or shutil.which("cc") or shutil.which("clang") or shutil.which("gcc")


def python_include_dir() -> str:
    return sysconfig.get_paths().get("include", "")


def freetds_include_dirs() -> list[Path]:
    dirs = [
        Path(p) for p in re.findall(r"-I\s*(\S+)", os.environ.get("CFLAGS", "") + " " + os.environ.get("CPPFLAGS", ""))
    ]
    if shutil.which("brew"):
        code, out = _run(["brew", "--prefix", "--installed", "freetds"])
        if code == 0 and out:
            dirs.append(Path(out.splitlines()[-1]) / "include")
    dirs += [Path("/opt/homebrew/include"), Path("/usr/local/include"), Path("/usr/include")]
    return dirs


def freetds_headers_found() -> Path | None:
    for d in freetds_include_dirs():
        if (d / "sqlfront.h").exists():
            return d
    return None


# ---------------------------------------------------------------- checks
def check_python() -> Result:
    v = sys.version_info[:2]
    text = f"{platform.python_implementation()} {platform.python_version()}"
    if v in SUPPORTED_PYTHON:
        return Result("PASS", "Python version", text)
    return Result(
        "FAIL",
        "Python version",
        f"{text}; supported: 3.11, 3.12, 3.13",
        "Install Python 3.12 and run `make venv` (see docs/installation.md, Prerequisites).",
    )


def check_venv() -> Result:
    in_venv = sys.prefix != sys.base_prefix
    project_venv = (REPO / ".venv").resolve()
    if in_venv and Path(sys.prefix).resolve() == project_venv:
        return Result("PASS", "Virtual environment", f"{sys.prefix}")
    if in_venv:
        return Result(
            "WARN",
            "Virtual environment",
            f"active, but not this project's .venv ({sys.prefix})",
            "Run `source .venv/bin/activate` in the project directory.",
        )
    if project_venv.exists():
        return Result(
            "WARN",
            "Virtual environment",
            ".venv exists but is not active",
            "Run `source .venv/bin/activate` (Windows/WSL: the same, inside WSL).",
        )
    return Result("FAIL", "Virtual environment", "no .venv in the project", "Run `make venv`.")


def check_native_build() -> list[Result]:
    """pymssql needs FreeTDS headers and a C compiler wherever no wheel exists."""
    where = f"{platform.system()} {platform.release()} {platform.machine()}"
    if sys.platform == "darwin":
        where = f"macOS {platform.mac_ver()[0]} {platform.machine()}"
    if pymssql_wheel_available():
        return [
            Result("PASS", "SQL Server driver (pymssql)", f"a prebuilt wheel exists for {where}; nothing to compile")
        ]
    results = [
        Result(
            "WARN",
            "SQL Server driver (pymssql)",
            f"no prebuilt wheel for {where}; `make setup` will compile it from source",
            "Compiling needs FreeTDS headers and a C compiler (checked below).",
        )
    ]
    headers = freetds_headers_found()
    if headers:
        results.append(Result("PASS", "FreeTDS headers", f"sqlfront.h in {headers}"))
    else:
        fix = {
            "darwin": "brew install freetds, then re-run `make setup` (it passes Homebrew's include and library paths)",
            "linux": "sudo apt-get install freetds-dev  (Debian/Ubuntu)  or  sudo dnf install freetds-devel",
        }.get("darwin" if sys.platform == "darwin" else "linux" if sys.platform.startswith("linux") else "", "")
        results.append(
            Result(
                "FAIL",
                "FreeTDS headers",
                "sqlfront.h not found (this is the 'sqlfront.h' build error)",
                fix or "Use WSL2 (Ubuntu) on Windows; see docs/installation.md.",
            )
        )
    compiler = find_compiler()
    if compiler:
        results.append(Result("PASS", "C compiler", compiler))
    else:
        fix = "xcode-select --install" if sys.platform == "darwin" else "sudo apt-get install build-essential"
        results.append(Result("FAIL", "C compiler", "not found", fix))
    if sys.platform.startswith("linux"):
        include = python_include_dir()
        if not (Path(include) / "Python.h").exists():
            results.append(
                Result(
                    "FAIL",
                    "Python development headers",
                    f"Python.h not in {include}",
                    "sudo apt-get install python3-dev  (or python3.12-dev for the version you use)",
                )
            )
    return results


def check_node() -> list[Result]:
    code, out = _run(["node", "--version"])
    if code != 0:
        return [Result("FAIL", "Node.js", "not found", "Install Node.js 22 (`nvm install` reads .nvmrc).")]
    v = _version(out)
    node = (
        Result("PASS", "Node.js", out)
        if v and v[0] in SUPPORTED_NODE
        else Result("FAIL", "Node.js", f"{out}; supported: 20 or 22", "Run `nvm install && nvm use` (reads .nvmrc).")
    )
    code, out = _run(["npm", "--version"])
    v = _version(out)
    npm = (
        Result("PASS", "npm", out)
        if code == 0 and v and v[0] >= 10
        else Result("FAIL", "npm", out or "not found", "npm 10 ships with Node.js 20 and 22; reinstall Node.js.")
    )
    return [node, npm]


def check_docker() -> list[Result]:
    if not shutil.which("docker"):
        return [
            Result(
                "FAIL",
                "Docker",
                "docker not found",
                "Install Docker Desktop (macOS, Windows with WSL2) or Docker Engine (Linux).",
            )
        ]
    results = [Result("PASS", "Docker", _run(["docker", "--version"])[1])]
    code, out = _run(["docker", "info", "--format", "{{.Architecture}} {{.OperatingSystem}}"])
    if code != 0:
        results.append(
            Result("FAIL", "Docker daemon", "not reachable", "Start Docker Desktop (or `sudo systemctl start docker`).")
        )
    else:
        results.append(Result("PASS", "Docker daemon", out))
        if "aarch64" in out or "arm64" in out:
            results.append(
                Result(
                    "WARN",
                    "Docker architecture",
                    "arm64 engine; the SQL Server image is amd64 only",
                    "Docker Desktop: Settings > General > enable 'Use Rosetta for x86_64/amd64 emulation'.",
                )
            )
    code, out = _run(["docker", "compose", "version"])
    results.append(
        Result("PASS", "Docker Compose", out)
        if code == 0
        else Result(
            "FAIL", "Docker Compose", "Compose v2 (`docker compose`) not found", "Install the Docker Compose v2 plugin."
        )
    )
    return results


def check_ports() -> list[Result]:
    results = []
    for port, what in PORTS.items():
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
                results.append(Result("PASS", f"Port {port}", f"free ({what})"))
            except OSError:
                results.append(
                    Result(
                        "WARN",
                        f"Port {port}",
                        f"in use ({what}); fine if it is this platform's container",
                        f"Otherwise stop what holds it (`lsof -i :{port}`).",
                    )
                )
    return results


def _read_env(path: Path) -> dict[str, str]:
    values = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values


REQUIRED_ENV = ("SNOWFLAKE_ACCOUNT", "SNOWFLAKE_USER", "SNOWFLAKE_PRIVATE_KEY_PATH", "MSSQL_SA_PASSWORD")
PLACEHOLDERS = ("your_user", "/path/to/", "myorg-myaccount", "change-me")


def check_environment() -> list[Result]:
    env_file = REPO / ".env"
    if not env_file.exists():
        return [
            Result(
                "FAIL", "Environment file", ".env not found", "cp .env.example .env && chmod 600 .env, then fill it in."
            )
        ]
    results = []
    mode = stat.S_IMODE(env_file.stat().st_mode)
    results.append(
        Result("PASS", "Environment file", ".env, mode 600")
        if mode & 0o077 == 0
        else Result("WARN", "Environment file", f".env is readable by others (mode {mode:o})", "chmod 600 .env")
    )
    values = {**_read_env(env_file), **{k: v for k, v in os.environ.items() if k in REQUIRED_ENV}}
    missing = [k for k in REQUIRED_ENV if not values.get(k) or any(p in values[k] for p in PLACEHOLDERS)]
    results.append(
        Result("PASS", "Required settings", ", ".join(REQUIRED_ENV))
        if not missing
        else Result(
            "FAIL",
            "Required settings",
            f"missing or placeholder: {', '.join(missing)}",
            "Edit .env (see .env.example).",
        )
    )
    for key in ("SNOWFLAKE_PRIVATE_KEY_PATH", "SNOWFLAKE_APP_PRIVATE_KEY_PATH"):
        if values.get(key):
            results.append(check_key_file(key, values[key]))
    return results


def check_key_file(key: str, value: str) -> Result:
    path = Path(os.path.expanduser(value))
    if not path.is_absolute():
        path = REPO / path
    if not path.exists():
        return Result(
            "FAIL",
            f"Snowflake key ({key})",
            f"{path} not found",
            "Create the key pair as in docs/installation.md, step 7, and point the setting at it.",
        )
    if not os.access(path, os.R_OK):
        return Result("FAIL", f"Snowflake key ({key})", f"{path} is not readable by you")
    head = path.read_text(errors="replace")[:100]
    if "PRIVATE KEY" not in head:
        return Result("FAIL", f"Snowflake key ({key})", f"{path} is not a PEM private key")
    if "ENCRYPTED" in head:
        return Result(
            "FAIL", f"Snowflake key ({key})", f"{path} is encrypted; the platform expects an unencrypted PKCS#8 key"
        )
    mode = stat.S_IMODE(path.stat().st_mode)
    if mode & 0o077:
        return Result(
            "WARN", f"Snowflake key ({key})", f"{path} is readable by others (mode {mode:o})", f"chmod 600 {path}"
        )
    return Result("PASS", f"Snowflake key ({key})", str(path))


# ---------------------------------------------------------------- report
SYMBOL = {"PASS": "PASS", "WARN": "WARN", "FAIL": "FAIL", "SKIP": "SKIP"}


def run(preflight: bool) -> list[Result]:
    venv = check_venv()
    if preflight and venv.status == "FAIL":  # installing elsewhere (CI, conda) is allowed, but say so
        venv.status = "WARN"
    results = [check_python(), venv, *check_native_build()]
    if not preflight:
        results += [*check_node(), *check_docker(), *check_ports(), *check_environment()]
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--preflight", action="store_true", help="only the checks `make setup` needs")
    args = parser.parse_args(argv)
    results = run(args.preflight)
    for r in results:
        print(f"{SYMBOL[r.status]}  {r.name}: {r.detail}")
        if r.fix and r.status in ("WARN", "FAIL"):
            print(f"      -> {r.fix}")
    failed = [r for r in results if r.status == "FAIL"]
    print(
        f"\n{len(failed)} failed, {sum(r.status == 'WARN' for r in results)} warnings, "
        f"{sum(r.status == 'PASS' for r in results)} passed."
    )
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
