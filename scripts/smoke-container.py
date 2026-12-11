import hashlib
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.client import HTTPConnection
from pathlib import Path
from subprocess import CalledProcessError, run
from tempfile import TemporaryDirectory
from urllib.parse import urlencode
from uuid import uuid4


POSTGRES_IMAGE = "docker.io/library/postgres:19.0@sha256:4ea94de574c17f0372722806c949757050fbb1cd7648410fe45d6bba275cc00e"


def docker(*args, capture=False, check=True):
    return run(["docker", *args], text=True, capture_output=capture, check=check).stdout


def wait_until(description, check):
    deadline = time.monotonic() + 30
    while True:
        try:
            if check():
                print(description, flush=True)
                return
        except (OSError, CalledProcessError):
            pass
        if time.monotonic() >= deadline:
            raise RuntimeError(f"Timed out: {description}")
        time.sleep(0.5)


def http(port, path, body=None):
    conn = HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        method, headers = ("GET", {}) if body is None else ("POST", {"Content-Type": "application/json"})
        conn.request(method, path, body, headers)
        reply = conn.getresponse()
        return reply.status, reply.read()
    finally:
        conn.close()


def verify_admin(public, internal, sql):
    admin = "/api/admin/v1/projects/arkclash-test/issues"
    projects = "/api/admin/v1/projects"
    ingest = "/v1/projects/arkclash-test/reports"
    assert http(public, admin)[0] == 404
    assert http(internal, admin)[0] == 404
    sql("INSERT INTO projects (slug) VALUES ('arkclash-test')")
    def admin_get(path):
        status, body = http(internal, path)
        assert status == 200, (path, status, body)
        return json.loads(body)

    empty = admin_get(admin)
    assert empty["total"] == empty["groupCount"] == 0
    assert empty["rows"] == [] and len(empty["trend"]) == 7
    assert http(internal, admin + "?range=100")[0] == 400
    assert http(internal, admin + "?after=invalid")[0] == 400

    occurred_at = datetime.now(timezone.utc).isoformat()
    build = {"app_version": "0.7.1", "release_id": "test-hap", "abi": "x86_64", "os_api": 26}
    linked = str(uuid4())

    def post(kind, frames, **fields):
        report = {"schema_version": 1, "event_id": str(uuid4()), "occurred_at": occurred_at,
                  "kind": kind, "process": "vpn", "build": build, "frames": frames,
                  "source": "go_runtime" if kind == "go_panic" else "hiappevent", **fields}
        response = http(public, ingest, json.dumps(report).encode())
        assert response[0] == 201, response

    native = [{"type": "native", "module": "libtest.so", "relative_pc": "0x100"}]
    go = [{"type": "go", "function": "main.run", "file": "main.go", "line": 42}]
    post("native_crash", native, incident_id=linked, signal={"number": 6, "code": -6})
    post("go_panic", go, incident_id=linked)
    for _ in range(12):
        post("go_panic", go)
    for number in range(7):
        post("native_crash", [{**native[0], "relative_pc": hex(number)}])

    first = admin_get(admin)
    assert first["total"] == 20 and first["groupCount"] == 8
    assert sum(day["count"] for day in first["trend"]) == first["total"]
    assert first["versions"] == ["0.7.1"]
    assert len(first["rows"]) == 7 and first["previousCursor"] is None
    second = admin_get(admin + "?" + urlencode({"after": first["nextCursor"]}))
    assert len(second["rows"]) == 1 and second["nextCursor"] is None
    assert second["rows"][0]["id"] not in {item["id"] for item in first["rows"]}
    back = admin_get(admin + "?" + urlencode({"before": second["previousCursor"]}))
    assert back["rows"] == first["rows"]
    filtered = admin_get(admin + "?kind=go_panic&version=0.7.1&process=vpn&q=Main.Run&sort=recent")
    assert filtered["total"] == 13 and filtered["groupCount"] == 1
    assert admin_get(admin + "?q=%25")["total"] == 0
    issue = filtered["rows"][0]
    assert issue["frame"] == go[0]

    issue_path = admin + "/" + issue["id"]
    detail = admin_get(issue_path)
    assert detail["issue"]["count"] == 13 and len(detail["timeline"]) == 12
    rest = admin_get(issue_path + "?" + urlencode({"after": detail["nextCursor"]}))
    assert len(rest["timeline"]) == 1 and rest["nextCursor"] is None
    entries = detail["timeline"] + rest["timeline"]
    assert len({entry["id"] for entry in entries}) == 13

    linked_id = sql(f"SELECT id FROM incidents WHERE association_key = '{linked}'")
    incident_path = issue_path + "/incidents/" + linked_id
    incident = admin_get(incident_path)
    assert incident["incident"]["abi"] == "x86_64" and incident["reportCount"] == 2
    assert [item["kind"] for item in incident["evidence"]] == ["go_panic", "native_crash"]
    expected_frames = [go, [{**native[0], "elf_build_id": None}]]
    actual_frames = [item["frames"] for item in incident["evidence"]]
    assert actual_frames == expected_frames, actual_frames
    assert http(internal, incident_path.replace("/arkclash-test/", "/arkclash/"))[0] == 404
    assert admin_get(projects + "/arkclash/issues")["total"] == 1
    sql(f"UPDATE incidents SET expires_at = now() WHERE id = '{linked_id}'")
    assert http(internal, incident_path)[0] == 404
    assert admin_get(issue_path)["issue"]["count"] == 12
    print("Admin queries use project-scoped incident counts, stable cursors, and stored evidence", flush=True)


def verify_symbolication(public, internal, sql, app, directory):
    endpoint = "/v1/projects/arkclash-test/reports"
    event = str(uuid4())
    module = "entry|entry|0.1.0|src/main/ets/pages/Index.ts"
    frames = [{"type": "arkts", "module": module, "line": 1, "column": 1}]
    body = json.dumps({
        "schema_version": 1, "event_id": event, "occurred_at": datetime.now(timezone.utc).isoformat(),
        "kind": "arkts_crash", "source": "hiappevent", "process": "ui",
        "build": {"app_version": "0.7.1", "release_id": "arkclash-symbol-smoke", "abi": "arm64-v8a", "os_api": 26},
        "frames": frames,
    }).encode()
    assert http(public, endpoint, body)[0] == 201
    status_sql = f"SELECT symbol_status FROM reports WHERE event_id = '{event}'"
    wait_until("Reports wait for matching ArkTS symbols", lambda: sql(status_sql) == "missing")
    def membership(event_id):
        return sql(f"""SELECT i.issue_id, i.id FROM incidents i JOIN reports r
                       ON (r.project_id, r.incident_id) = (i.project_id, i.id)
                       WHERE r.event_id = '{event_id}'""").split("|")
    original_issue, original_incident = membership(event)
    data = json.dumps({module: {
        "version": 3, "sources": ["entry/src/main/ets/pages/Index.ets"], "names": ["onStart"], "mappings": "AAqBGA",
    }}).encode()
    digest = hashlib.sha256(data).hexdigest()
    artifact = directory / digest
    artifact.write_bytes(data)
    artifact.chmod(0o644)
    register = ("exec", app, "/usr/local/bin/munin", "symbols", "register", "arkclash-test", "arkts", "arm64-v8a")
    docker(*register, "unrelated-release", digest)
    assert sql(status_sql) == "missing"
    docker(*register, "arkclash-symbol-smoke", digest)
    wait_until("Late symbol registration resolves the stored report", lambda: sql(status_sql) == "resolved")
    issue, incident = membership(event)
    assert incident == original_incident and issue != original_issue
    projects = "/api/admin/v1/projects/arkclash-test/issues"
    status, detail = http(internal, f"{projects}/ARK-{original_issue}/incidents/{incident}")
    assert status == 200, (status, detail)
    detail = json.loads(detail)
    assert detail["issue"]["id"] == f"ARK-{issue}"
    evidence = detail["evidence"][0]
    assert evidence["frames"] == frames and evidence["symbolStatus"] == "resolved"
    assert evidence["symbolizedFrames"] == [{
        "index": 0, "name": "onStart", "file": "entry/src/main/ets/pages/Index.ets", "line": 22, "column": 4,
    }], evidence
    assert http(public, endpoint, body)[0] == 200

    def other_build(release, name, mappings):
        payload = json.loads(body)
        event_id = str(uuid4())
        payload["event_id"] = event_id
        payload["build"]["app_version"] = "0.7.2"
        payload["build"]["release_id"] = release
        mapping = json.dumps({module: {
            "version": 3, "sources": ["entry/src/main/ets/pages/Index.ets"],
            "names": [name] if name else [], "mappings": mappings,
        }}).encode()
        map_digest = hashlib.sha256(mapping).hexdigest()
        symbol = directory / map_digest
        symbol.write_bytes(mapping)
        symbol.chmod(0o644)
        docker(*register, release, map_digest)
        assert http(public, endpoint, json.dumps(payload).encode())[0] == 201
        wait_until(f"ArkTS resolves {release}", lambda: sql(
            f"SELECT symbol_status FROM reports WHERE event_id = '{event_id}'") == "resolved")
        return membership(event_id)[0]

    assert other_build("same-function", "onStart", "AAgCGA") == issue
    assert other_build("different-function", "onStop", "AAgCGA") != issue
    assert other_build("unnamed-function", None, "AAgCG") != issue
    status, issues = http(internal, projects + "?q=onStart")
    assert status == 200, (status, issues)
    groups = json.loads(issues)["rows"]
    assert len(groups) == 1 and groups[0]["id"] == f"ARK-{issue}" and groups[0]["count"] == 2
    print("Stable symbols regroup across builds and preserve incident links", flush=True)


def smoke(image):
    name = f"munin-smoke-{os.getpid()}"
    db, app = f"{name}-db", f"{name}-app"
    database_env = ("--env", "DATABASE_URL=postgres://munin:smoke-test@postgres/munin")
    db_args = ("--env", "POSTGRES_USER=munin", "--env", "POSTGRES_DB=munin",
               "--env", "POSTGRES_PASSWORD=smoke-test")

    def sql(statement):
        return docker("exec", "--env", "PGPASSWORD=smoke-test", db, "psql", "-h", "127.0.0.1",
                      "-U", "munin", "-d", "munin", "-Atqc", statement, capture=True).strip()

    def published_port(port):
        return int(docker("port", app, f"{port}/tcp", capture=True).strip().rsplit(":", 1)[1])

    symbol_files = TemporaryDirectory(prefix="munin-smoke-symbols-")
    symbol_dir = Path(symbol_files.name)
    symbol_dir.chmod(0o755)
    docker("network", "create", name, capture=True)
    try:
        docker("run", "-d", "--name", db, "--network", name, "--network-alias", "postgres",
               *db_args, POSTGRES_IMAGE, capture=True)
        wait_until("PostgreSQL 19.0 is available", lambda: sql("SHOW server_version").startswith("19.0"))
        docker("run", "-d", "--name", app, "--network", name, "--read-only", "--stop-timeout", "15",
               *database_env, "--env", "MUNIN_INTERNAL_BIND=0.0.0.0:8081",
               "--env", "MUNIN_SYMBOL_DIR=/symbols", "--volume", f"{symbol_dir}:/symbols:ro",
               "-p", "127.0.0.1::8080", "-p", "127.0.0.1::8081", image, capture=True)
        public, internal = published_port(8080), published_port(8081)
        wait_until("Public listener is live", lambda: http(public, "/livez")[0] == 200)
        assert http(public, "/readyz")[0] == 404
        assert http(internal, "/readyz")[0] == 503
        for _ in range(2):
            docker("run", "--rm", "--network", name, "--read-only", *database_env, image, "migrate")
        wait_until("Migrations applied", lambda: http(internal, "/readyz")[0] == 204)

        event_id = str(uuid4())
        report = json.dumps({
            "schema_version": 1, "event_id": event_id,
            "occurred_at": datetime.now(timezone.utc).isoformat(),
            "kind": "native_crash", "source": "hiappevent", "process": "vpn",
            "build": {"app_version": "0.7.0", "abi": "arm64-v8a", "os_api": 26},
            "signal": {"number": 6, "code": -6},
            "frames": [{"type": "native", "module": "libclash.so", "relative_pc": "0x12f0"}],
        }).encode()

        def post_report():
            status, body = http(public, "/v1/projects/arkclash/reports", report)
            return status, json.loads(body)

        docker("stop", db, capture=True)
        assert http(public, "/livez")[0] == 200
        assert http(internal, "/readyz")[0] == 503
        status, body = post_report()
        assert status == 503 and body["code"] == "storage_unavailable", (status, body)
        docker("start", db, capture=True)
        wait_until("Database readiness recovered", lambda: http(internal, "/readyz")[0] == 204)
        with ThreadPoolExecutor(max_workers=8) as pool:
            replies = [pool.submit(post_report) for _ in range(8)]
        statuses = []
        for reply in replies:
            status, body = reply.result()
            assert body == {"schema_version": 1, "event_id": event_id,
                            "status": {201: "accepted", 200: "duplicate"}.get(status)}, (status, body)
            statuses.append(status)
        assert sorted(statuses) == [200] * 7 + [201], statuses
        assert sql(f"SELECT count(*) FROM reports WHERE event_id = '{event_id}'") == "1"
        print("Concurrent retry persisted one report", flush=True)
        verify_admin(public, internal, sql)
        verify_symbolication(public, internal, sql, app, symbol_dir)
        docker("stop", app, capture=True)
        assert docker("inspect", "--format", "{{.State.ExitCode}}", app, capture=True).strip() == "0"
    except Exception:
        docker("logs", "--tail", "25", app, check=False)
        docker("logs", "--tail", "25", db, check=False)
        raise
    finally:
        docker("rm", "-fv", app, db, capture=True, check=False)
        docker("network", "rm", name, capture=True, check=False)
        symbol_files.cleanup()


if __name__ == "__main__":
    smoke(sys.argv[1])
