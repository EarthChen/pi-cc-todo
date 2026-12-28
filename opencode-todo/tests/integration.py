"""Exercise the installed plugin using an isolated, real OpenCode server and a fake model."""

import base64
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import queue
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener


PLUGIN = Path(os.environ.get("OPENCODE_TODO_PLUGIN", Path(__file__).resolve().parents[1])).resolve()
MODEL = {"providerID": "todo-fixture", "id": "fixture"}
tool_requests = queue.Queue()
model_replies = queue.Queue()


class Model(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        system_text = "\n".join(
            str(msg.get("content", ""))
            for msg in request.get("messages", [])
            if msg.get("role") == "system"
        )
        non_system_text = "\n".join(
            str(msg.get("content", ""))
            for msg in request.get("messages", [])
            if msg.get("role") != "system"
        )
        tool_requests.put(([tool.get("function", {}).get("name") for tool in request.get("tools", [])], system_text, non_system_text))
        calls = model_replies.get_nowait() if not model_replies.empty() else []
        if calls:
            delta = {"tool_calls": [
                {"index": index, "id": f"call_{secrets.token_hex(8)}", "type": "function", "function": {
                    "name": name, "arguments": json.dumps(arguments),
                }}
                for index, (name, arguments) in enumerate(calls)
            ]}
        else:
            delta = {"content": "Fixture finished."}
        common = {"id": f"chatcmpl-{secrets.token_hex(6)}", "object": "chat.completion.chunk", "created": 1, "model": "fixture"}
        chunks = [
            {**common, "choices": [{"index": 0, "delta": {"role": "assistant", **delta}, "finish_reason": None}]},
            {**common, "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls" if calls else "stop"}]},
        ]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for chunk in chunks:
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


def configure(home, model_port, enabled, options=None):
    config = home / "config/opencode/opencode.json"
    config.parent.mkdir(parents=True, exist_ok=True)
    plugins = config.parent / "plugins"
    plugins.mkdir(exist_ok=True)
    entry = plugins / "opencode-todo"
    if enabled and options is None:
        entry.symlink_to(PLUGIN, target_is_directory=True)
    else:
        entry.unlink(missing_ok=True)
    settings = {
        "model": "todo-fixture/fixture",
        "providers": {"todo-fixture": {
            "package": "@opencode/ai/providers/openai-compatible",
            "settings": {"baseURL": f"http://127.0.0.1:{model_port}/v1", "apiKey": "fixture"},
            "models": {"fixture": {"name": "Todo fixture", "limit": {"context": 64000, "output": 4096}}},
        }},
        "experimental": {"todo": True},
    }
    if enabled and options is not None:
        settings["plugins"] = [{"package": str(PLUGIN), "options": options}]
    config.write_text(json.dumps(settings))


@contextmanager
def service(executable, home, workspace):
    password = secrets.token_urlsafe(24)
    env = {key: os.environ[key] for key in ("PATH", "LANG", "TMPDIR") if key in os.environ}
    env.update({
        "HOME": str(home), "OPENCODE_PASSWORD": password,
        **{f"XDG_{name.upper()}_HOME": str(home / name) for name in ("config", "data", "cache", "state")},
    })
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    opener = build_opener(ProxyHandler({}))
    headers = {
        "Content-Type": "application/json",
        "Authorization": "Basic " + base64.b64encode(f"opencode:{password}".encode()).decode(),
    }

    def api(path, body=None, method=None):
        request = Request(f"http://127.0.0.1:{port}{path}", method=method, headers=headers,
                          data=json.dumps(body).encode() if body is not None else None)
        with opener.open(request, timeout=14) as response:
            body = response.read()
            return json.loads(body) if body else None

    with (home / "server.log").open("w+") as log:
        child = subprocess.Popen([executable, "serve", "--hostname", "127.0.0.1", "--port", str(port), "--print-logs"],
                                 env=env, cwd=workspace, stdout=log, stderr=log)
        try:
            for _ in range(80):
                if child.poll() is not None:
                    raise RuntimeError("OpenCode exited before startup")
                try:
                    api("/api/info")
                    break
                except HTTPError as error:
                    if error.code != 503:
                        raise
                    time.sleep(0.1)
                except URLError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("OpenCode did not start")
            yield api
        except Exception as error:
            if isinstance(error, HTTPError):
                print(f"HTTP {error.code}: {error.read().decode()}", file=sys.stderr)
            log.seek(0)
            lines = [line for line in log if not line.startswith("server password")]
            print("".join(line for line in lines if "level=WARN" in line or "level=ERROR" in line), file=sys.stderr)
            print("".join(lines[-18:]), file=sys.stderr)
            raise
        finally:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


def run_test(executable, home, workspace, model_port):
    scope = "?" + urlencode({"location[directory]": str(workspace)})

    def get(api, session):
        return api("/api/rpc/opencode-todo/get" + scope, {"input": {"sessionID": session}})["output"]["tasks"]

    def first_read(api, session):
        # Locations activate plugins asynchronously on first access.
        for attempt in range(35):
            try:
                return get(api, session)
            except HTTPError as error:
                if error.code != 400 or attempt == 34:
                    raise
                if json.load(error).get("type") != "rpc.unavailable":
                    raise
                time.sleep(0.12)

    def wait(api, session):
        api(f"/api/experimental/session/{session}/wait", {})
        info = api(f"/api/session/{session}")["data"]
        assert info.get("outcome") == "succeeded", info

    def turn(api, session, text, steps=(), expected_tool="todo"):
        while not tool_requests.empty():
            tool_requests.get_nowait()
        for calls in steps:
            model_replies.put(calls)
        api(f"/api/session/{session}/prompt", {"text": text})
        wait(api, session)
        assert model_replies.empty(), "The model did not reach every fixture step"
        observed = []
        while not tool_requests.empty():
            observed.append(tool_requests.get_nowait())
        assert observed, "Expected at least one model request"
        tools, system_text, _ = observed[0]
        other = "todowrite" if expected_tool == "todo" else "todo"
        assert expected_tool in tools and other not in tools, tools
        if expected_tool == "todo":
            assert "## Todo\n- Proactively call todo(action:'create')" in system_text, system_text[:300]
        else:
            assert "## Todo\n- Proactively call todo(action:'create')" not in system_text, system_text[:300]
        return observed

    def todo(action, **fields):
        return "todo", {"action": action, **fields}

    configure(home, model_port, enabled=True)
    with service(executable, home, workspace) as api:
        session = api("/api/session", {"title": "Todo fixture", "model": MODEL})["data"]["id"]
        assert first_read(api, session) == []
        turn(api, session, "Create the task list", [
            [todo("create", tasks=[{"subject": "Read"}, {"subject": "Fix"}])],
            [todo("create", subject="Verify", blockedBy=[2]), todo("create", subject="Review")],
            [todo("update", id=1, status="in_progress", activeForm="Reading")],
        ])
        created = get(api, session)
        assert [row["id"] for row in created] == [1, 2, 3, 4], created
        assert {row["subject"] for row in created[2:]} == {"Review", "Verify"}
        assert created[0]["activeForm"] == "Reading"
        verify = next(row["id"] for row in created if row["subject"] == "Verify")
        turn(api, session, "Reject a dependency cycle", [[todo("update", id=2, addBlockedBy=[verify])]])
        assert get(api, session) == created
        rejected_clear = turn(api, session, "Reject a selective clear", [[todo("clear", ids=[2])]])
        assert "ids[] is only supported on delete" in rejected_clear[-1][2]
        assert get(api, session) == created
        fork = api(f"/api/session/{session}/fork", {})["data"]["id"]
        assert get(api, fork) == created
        plugins = api("/api/plugin" + scope)["data"]
        plugin = next(p for p in plugins if p.get("id") == "opencode-todo")
        assert plugin["state"]["status"] == "active", plugin
        assert all(plugin["features"].get(part) for part in ("server", "tui", "gui", "rpc")), plugin
        assert all(p.get("id") != "pi-cc-todo" for p in plugins), plugins
        gui = api("/api/plugin/gui?" + urlencode({
            "location[directory]": str(workspace), "id": "opencode-todo", "include": "files",
        }))
        gui = gui.get("data") or gui
        manifest = next(file["content"] for file in gui["files"] if file["path"] == "plugin.toml")
        assert 'id = "opencode-todo"' in manifest and 'name = "opencode-todo"' in manifest

        legacy = api("/api/session", {"title": "Legacy Todo fixture", "model": MODEL})["data"]["id"]
        api(f"/api/session/{legacy}/synthetic", {
            "text": "Legacy Todo archive", "resume": False,
            "metadata": {"piCcTodo": {"version": 1, "revision": 3, "nextId": 2,
                                      "tasks": [{"id": 1, "subject": "Legacy task", "status": "pending"}]}},
        })
        turn(api, legacy, "Record previous Todo history")
        legacy_fork = api(f"/api/session/{legacy}/fork", {})["data"]["id"]
        assert get(api, legacy_fork) == [{"id": 1, "subject": "Legacy task", "status": "pending"}]
        print("Named plugin discovery, concurrent creation, cycle rejection, current and legacy forks: passed")

    with service(executable, home, workspace) as api:
        assert first_read(api, session) == created, "Did not restore the same state after restart"
        turn(api, session, "Finish the batch", [[todo("update", id=i, status="completed") for i in range(1, 5)]])
        finished = get(api, session)
        assert len(finished) == 4 and all(row["status"] == "completed" for row in finished), finished
        assert get(api, fork) == created, "A different session was modified"
        api(f"/api/session/{session}/compact", {})
        wait(api, session)
        assert get(api, session) == finished, "Compaction retired the batch prematurely"
        turn(api, session, "New execution", [[todo("create", subject="Fresh batch")]])
        fresh = get(api, session)
        assert fresh == [{"id": 1, "subject": "Fresh batch", "status": "pending"}], fresh
        turn(api, session, "Pivot and batch delete", [
            [todo("create", tasks=[{"subject": "Keep parallel"}, {"subject": "Drop old"}])],
            [todo("delete", ids=[1, 3])],
        ])
        assert get(api, session) == [{"id": 2, "subject": "Keep parallel", "status": "pending"}]
        turn(api, session, "Delete last visible task and restart at #1", [
            [todo("delete", ids=[2])],
            [todo("create", tasks=[
                {"subject": "Parallel A", "status": "in_progress", "activeForm": "Running A"},
                {"subject": "Parallel B", "status": "in_progress", "activeForm": "Running B"},
                {"subject": "Combine"},
            ])],
            [todo("update", updates=[{"id": 3, "addBlockedBy": [1, 2]}])],
        ])
        parallel = get(api, session)
        assert parallel == [
            {"id": 1, "subject": "Parallel A", "status": "in_progress", "activeForm": "Running A"},
            {"id": 2, "subject": "Parallel B", "status": "in_progress", "activeForm": "Running B"},
            {"id": 3, "subject": "Combine", "status": "pending", "blockedBy": [1, 2]},
        ], parallel
        turn(api, session, "Reject invalid create status, reject invalid atomic batch update, and complete batch", [
            [todo("create", subject="Bad status", status="completed")],
            [todo("update", updates=[{"id": 1, "status": "completed"}, {"id": 99, "status": "completed"}])],
            [todo("update", updates=[{"id": 1, "status": "completed"}, {"id": 2, "status": "completed"}, {"id": 3, "status": "completed"}])],
        ])
        done_parallel = get(api, session)
        assert all(row["status"] == "completed" for row in done_parallel) and len(done_parallel) == 3, done_parallel

        # Post-discovery one-shot nudge: after 2 non-todo tool steps with no tasks, step 3 gets the ephemeral reminder once.
        nudge_session = api("/api/session", {"title": "Nudge fixture", "model": MODEL})["data"]["id"]
        nudge_obs = turn(api, nudge_session, "Explore codebase deeply", [
            [("glob", {"pattern": "*"})],
            [("glob", {"pattern": "*.md"})],
            [("glob", {"pattern": "*.ts"})],
        ])
        assert len(nudge_obs) == 4, len(nudge_obs)
        assert "<system-reminder>" not in nudge_obs[0][2]
        assert "<system-reminder>" not in nudge_obs[1][2]
        assert "<system-reminder>" in nudge_obs[2][2] and 'todo(action:"create")' in nudge_obs[2][2], nudge_obs[2][2]
        assert "<system-reminder>" not in nudge_obs[3][2], "nudge must be ephemeral and one-shot"
        print("Restart, per-session storage, compaction, next-run retirement, batch delete, batch update, post-discovery nudge and fresh ID reset: passed")

    configure(home, model_port, enabled=False)
    with service(executable, home, workspace) as api:
        turn(api, session, "Native Todo restored", expected_tool="todowrite")
        print("Native Todo restored when the plugin is disabled: passed")

    retained_home = home / "retained"
    configure(retained_home, model_port, enabled=True, options={"keepCompleted": 1})
    with service(executable, retained_home, workspace) as api:
        session = api("/api/session", {"title": "Retained Todo fixture", "model": MODEL})["data"]["id"]
        turn(api, session, "Finish a previous task", [
            [todo("create", subject="Previous task")],
            [todo("update", id=1, status="completed")],
        ])
        discovery = [[("glob", {"pattern": "*"})], [("glob", {"pattern": "*.md"})]]
        observed = turn(api, session, "Explore a new project", discovery)
        assert len(observed) == 3
        assert 'todo(action:"create")' in observed[2][2]
        assert get(api, session) == [{"id": 1, "subject": "Previous task", "status": "completed"}]

        turn(api, session, "Start another task", [[todo("create", subject="Unfinished task")]])
        observed = turn(api, session, "Explore while the task is open", discovery)
        assert len(observed) == 3
        assert 'todo(action:"create")' not in observed[2][2]
        print("Completed history allows the discovery reminder; open plans suppress it: passed")


if __name__ == "__main__":
    executable = shutil.which(sys.argv[1] if len(sys.argv) > 1 else "opencode")
    if not executable:
        raise SystemExit("OpenCode is required")
    with tempfile.TemporaryDirectory(prefix="opencode-todo-") as project, \
            ThreadingHTTPServer(("127.0.0.1", 0), Model) as model:
        thread = threading.Thread(target=model.serve_forever, daemon=True)
        thread.start()
        try:
            home = Path(project) / "home"
            workspace = Path(project) / "workspace"
            workspace.mkdir()
            run_test(executable, home, workspace, model.server_port)
        finally:
            model.shutdown()
            thread.join()
