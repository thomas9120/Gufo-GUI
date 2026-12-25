"""Shared schema-1 validator for Windows and Linux installer plan JSON payloads."""

from tools.installer.core import validate_branch, validate_repository


_COMMON_REQUIRED_KEYS = frozenset({
    "schema", "root", "gufoPath", "repository", "branch", "jobs",
    "packages", "missing", "rock", "xrt",
})
_WINDOWS_REQUIRED_KEYS = frozenset({"machine", "space", "vcpkg"})
_LINUX_REQUIRED_KEYS = frozenset({"requiresSudo", "pkexecAvailable", "systemPackages", "packageManager"})
_TOOL_ACTIONS = {
    "windows": {
        "package": frozenset({"reuse", "install"}),
        "rock": frozenset({"reuse", "download"}),
        "xrt": frozenset({"reuse", "download"}),
        "vcpkg": frozenset({"reuse", "prepare"}),
    },
    "linux": {
        "package": frozenset({"reuse", "install"}),
        "rock": frozenset({"reuse", "install manually"}),
        "xrt": frozenset({"reuse", "install manually"}),
    },
}


def _is_int(value):
    return type(value) is int


def _is_number(value):
    return type(value) in (int, float)


def _assert_nonempty_str(value, field):
    if not isinstance(value, str) or not value.strip():
        raise AssertionError(f"plan.{field}: expected non-empty string, got {value!r}")


def _assert_str(value, field):
    if not isinstance(value, str):
        raise AssertionError(f"plan.{field}: expected string, got {value!r}")


def _assert_tool_entry(entry, field, *, allowed_actions, require_version=False):
    if not isinstance(entry, dict):
        raise AssertionError(f"plan.{field}: expected object, got {entry!r}")
    _assert_str(entry.get("path"), f"{field}.path")
    action = entry.get("action")
    if action not in allowed_actions:
        raise AssertionError(
            f"plan.{field}.action: expected one of {sorted(allowed_actions)}, got {action!r}"
        )
    if require_version:
        _assert_nonempty_str(entry.get("version"), f"{field}.version")


def assert_valid_plan(plan, *, platform):
    """Assert that a schema-1 installer plan matches the cross-platform and platform contract."""
    if platform not in ("windows", "linux"):
        raise ValueError(f"Unsupported plan platform: {platform!r}")
    if not isinstance(plan, dict):
        raise AssertionError(f"plan: expected object, got {type(plan).__name__}")

    required = _COMMON_REQUIRED_KEYS | (
        _WINDOWS_REQUIRED_KEYS if platform == "windows" else _LINUX_REQUIRED_KEYS
    )
    missing_keys = sorted(required - plan.keys())
    if missing_keys:
        raise AssertionError(f"plan ({platform}) missing required keys: {missing_keys}")

    if not _is_int(plan["schema"]) or plan["schema"] != 1:
        raise AssertionError(f"plan.schema: expected integer 1, got {plan['schema']!r}")
    _assert_nonempty_str(plan["root"], "root")
    _assert_nonempty_str(plan["gufoPath"], "gufoPath")
    _assert_nonempty_str(plan["repository"], "repository")
    try:
        validate_repository(plan["repository"])
    except ValueError as exc:
        raise AssertionError(f"plan.repository: {exc}") from exc
    _assert_nonempty_str(plan["branch"], "branch")
    try:
        validate_branch(plan["branch"])
    except ValueError as exc:
        raise AssertionError(f"plan.branch: {exc}") from exc
    if not _is_int(plan["jobs"]) or not 1 <= plan["jobs"] <= 64:
        raise AssertionError(f"plan.jobs: expected integer 1..64, got {plan['jobs']!r}")

    actions = _TOOL_ACTIONS[platform]
    packages = plan["packages"]
    if not isinstance(packages, list) or not packages:
        raise AssertionError(f"plan.packages: expected non-empty list, got {packages!r}")
    for index, pkg in enumerate(packages):
        if not isinstance(pkg, dict):
            raise AssertionError(f"plan.packages[{index}]: expected object, got {pkg!r}")
        _assert_nonempty_str(pkg.get("name"), f"packages[{index}].name")
        _assert_str(pkg.get("path"), f"packages[{index}].path")
        if pkg.get("action") not in actions["package"]:
            raise AssertionError(
                f"plan.packages[{index}].action: expected one of {sorted(actions['package'])}, "
                f"got {pkg.get('action')!r}"
            )
        if platform == "windows":
            _assert_str(pkg.get("wingetId"), f"packages[{index}].wingetId")
            _assert_str(pkg.get("version"), f"packages[{index}].version")

    missing = plan["missing"]
    if not isinstance(missing, list) or not all(isinstance(item, str) for item in missing):
        raise AssertionError(f"plan.missing: expected list of strings, got {missing!r}")

    _assert_tool_entry(plan["rock"], "rock", allowed_actions=actions["rock"], require_version=(platform == "windows"))
    _assert_tool_entry(plan["xrt"], "xrt", allowed_actions=actions["xrt"], require_version=(platform == "windows"))

    if platform == "windows":
        machine = plan["machine"]
        if not isinstance(machine, dict):
            raise AssertionError(f"plan.machine: expected object, got {machine!r}")
        _assert_str(machine.get("cpu"), "machine.cpu")
        _assert_str(machine.get("os"), "machine.os")
        if not _is_int(machine.get("build")):
            raise AssertionError(f"plan.machine.build: expected integer, got {machine.get('build')!r}")
        if not _is_number(machine.get("ramGiB")):
            raise AssertionError(f"plan.machine.ramGiB: expected number, got {machine.get('ramGiB')!r}")

        space = plan["space"]
        if not isinstance(space, list):
            raise AssertionError(f"plan.space: expected list, got {space!r}")
        for index, entry in enumerate(space):
            if not isinstance(entry, dict):
                raise AssertionError(f"plan.space[{index}]: expected object, got {entry!r}")
            _assert_nonempty_str(entry.get("root"), f"space[{index}].root")
            if not _is_number(entry.get("freeGiB")):
                raise AssertionError(f"plan.space[{index}].freeGiB: expected number, got {entry.get('freeGiB')!r}")

        _assert_tool_entry(plan["vcpkg"], "vcpkg", allowed_actions=actions["vcpkg"])
    else:
        if type(plan["requiresSudo"]) is not bool:
            raise AssertionError(f"plan.requiresSudo: expected bool, got {plan['requiresSudo']!r}")
        if type(plan["pkexecAvailable"]) is not bool:
            raise AssertionError(f"plan.pkexecAvailable: expected bool, got {plan['pkexecAvailable']!r}")
        sys_pkgs = plan["systemPackages"]
        if not isinstance(sys_pkgs, list) or not all(isinstance(item, str) for item in sys_pkgs):
            raise AssertionError(f"plan.systemPackages: expected list of strings, got {sys_pkgs!r}")
        _assert_str(plan["packageManager"], "packageManager")
