"""Print what this install can do. Reads nothing from the network.

  python check_install.py
"""

from __future__ import annotations

import json
import sys

from readiness import build_readiness
from service_config import Settings


def main() -> int:
    report = build_readiness(Settings.from_env())
    print(json.dumps(report, indent=2))
    return 0 if report["vision"]["ready"] else 1


if __name__ == "__main__":
    sys.exit(main())
