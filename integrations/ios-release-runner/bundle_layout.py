"""Every shipped application/extension, including nested watchOS companions."""


def shipped_bundles(main):
    return [main, *sorted(path for path in main.rglob("*")
                          if path.is_dir() and path.suffix in (".app", ".appex"))]
