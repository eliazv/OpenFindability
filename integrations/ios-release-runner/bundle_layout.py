"""Every shipped application/extension, including nested watchOS companions."""


def shipped_bundles(main):
    return [main, *sorted(path for path in main.rglob("*")
                          if path.is_dir() and path.suffix in (".app", ".appex"))]


def layout_problems(main):
    """Nested apps outside Watch/ make altool fail with 'Unable to detect platform'."""
    return [f"{path.relative_to(main).as_posix()} must be embedded in Watch/, not {path.parent.name}/"
            for path in main.rglob("*.app")
            if path.is_dir() and path.parent.relative_to(main).as_posix() != "Watch"]
