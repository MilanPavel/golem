import sys

from golem.cli import main


def run_python_code() -> bool:
    """Run ``<binary> -I -c <code> <args>`` as ``python -I -c`` would; True when it was that.

    A frozen build has no ``python`` to start, and ``sys.executable`` is the binary itself. The
    workflow registry reads each workflow file in a subprocess with exactly that command, so the
    binary answers it here, before the command line is parsed."""
    if getattr(sys, "frozen", False) and len(sys.argv) > 3 and sys.argv[1:3] == ["-I", "-c"]:
        code = sys.argv[3]
        sys.argv = ["-c", *sys.argv[4:]]
        exec(compile(code, "<string>", "exec"), {"__name__": "__main__"})
        return True
    return False


if __name__ == "__main__":
    if run_python_code():
        raise SystemExit(0)
    raise SystemExit(main())
