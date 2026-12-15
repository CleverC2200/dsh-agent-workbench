import re


def sqlite_snapshot_dates(sql):
    return re.sub(
        r"(?:CAST\(:(gea_p\d+)\s+AS\s+DATE\)|DATE\(:(gea_p\d+)\))\s*-\s*INTERVAL\s+'(\d+)'\s+DAY",
        lambda match: f"DATE(:{match[1] or match[2]}, '-{match[3]} days')",
        sql,
        flags=re.IGNORECASE,
    )
