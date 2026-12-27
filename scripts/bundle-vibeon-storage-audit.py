"""Bundle fixed VibeOn audit or explicit one-time cleanup as stdin script."""
import base64
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODULES = ("release_uploads_manifest", "release_capacity", "release_retention")

def bundle(*, cleanup=False):
    lines = ["import base64, sys, types",
             "def _load(name, source):",
             "    module = types.ModuleType(name)",
             "    sys.modules[name] = module",
             "    exec(compile(base64.b64decode(source), name + '.py', 'exec'), module.__dict__)",
             "try:"]
    for name in MODULES:
        data = (ROOT / "deploy" / (name + ".py")).read_bytes()
        lines.append("    _load(" + repr(name) + ", " + repr(base64.b64encode(data).decode("ascii")) + ")")
    lines.extend(["except Exception:", "    print('{\"status\":\"unavailable\",\"phase\":\"module_bundle\"}')", "    raise SystemExit(1)"])
    if cleanup:
        lines.append("sys.argv = [sys.argv[0], '--cleanup-scoped-legacy']")
    source = (ROOT / "scripts" / "observe-vibeon-storage.py").read_bytes()
    lines.append("exec(compile(base64.b64decode(" + repr(base64.b64encode(source).decode("ascii")) + "), 'observe-vibeon-storage.py', 'exec'), globals())")
    return "\n".join(lines) + "\n"

if __name__ == "__main__":
    result = bundle()
    compile(result, "vibeon-storage-audit.bundle.py", "exec")
    if sys.argv[1:] == ["--check"]:
        compile(bundle(cleanup=True), "vibeon-scoped-cleanup.bundle.py", "exec")
        print("Fixed audit and scoped cleanup bundles compile; not executed")
    elif sys.argv[1:] == ["--cleanup-scoped-legacy"]:
        cleanup = bundle(cleanup=True)
        compile(cleanup, "vibeon-scoped-cleanup.bundle.py", "exec")
        sys.stdout.write(cleanup)
    elif not sys.argv[1:]:
        sys.stdout.write(result)
    else:
        raise SystemExit("unsupported invocation")
