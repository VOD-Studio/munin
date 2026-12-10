import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.client import HTTPConnection
from subprocess import CalledProcessError, run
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

    docker("network", "create", name, capture=True)
    try:
        docker("run", "-d", "--name", db, "--network", name, "--network-alias", "postgres",
               *db_args, POSTGRES_IMAGE, capture=True)
        wait_until("PostgreSQL 19.0 is available", lambda: sql("SHOW server_version").startswith("19.0"))
        docker("run", "-d", "--name", app, "--network", name, "--read-only", "--stop-timeout", "15",
               *database_env, "--env", "MUNIN_INTERNAL_BIND=0.0.0.0:8081",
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
        docker("stop", app, capture=True)
        assert docker("inspect", "--format", "{{.State.ExitCode}}", app, capture=True).strip() == "0"
    except Exception:
        docker("logs", "--tail", "25", app, check=False)
        docker("logs", "--tail", "25", db, check=False)
        raise
    finally:
        docker("rm", "-fv", app, db, capture=True, check=False)
        docker("network", "rm", name, capture=True, check=False)


if __name__ == "__main__":
    smoke(sys.argv[1])
