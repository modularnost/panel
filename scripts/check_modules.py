"""Run from the repository root with jsonschema installed."""
import hashlib
import hmac
import json
import os
import re
import socket
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from jsonschema import Draft202012Validator

import module_specs as specs  # Checks the committed documents before starting servers.


def schema(name):
    data = json.loads((specs.output / (name + ".json")).read_text())
    Draft202012Validator.check_schema(data)
    return Draft202012Validator(data)


manifest = schema("manifest.schema")
ui = schema("ui.schema")
api = json.loads((specs.output / "openapi.json").read_text())
for item in api["components"]["schemas"].values():
    Draft202012Validator.check_schema(item)


def validate(name, body):
    Draft202012Validator({"components": api["components"], **specs.ref(name)}).validate(body)


for bad in [{"name": "x", "version": "1", "contract": 3},
            {"contract": 4, "name": "x", "version": "1", "permissions": ["service:read"]},
            {"contract": 4, "version": "1"}]:
    assert not manifest.is_valid(bad)
for kind, value in [("switch", "false"), ("number", "0"), ("multiselect", [0]),
                    ("password", "stored"), ("unknown", "x")]:
    field = {"name": "x", "type": kind, "value": value}
    if kind == "multiselect":
        field["options"] = []
    assert not ui.is_valid({"ui": 2, "blocks": [{"type": "form", "action": "/action/x", "fields": [field]}]})


guide = Path("docs/modules.md").read_text(encoding="utf-8")
assert "https://github.com/modularnost/module-catalog#submit-a-module)" in guide


for sample in re.findall(r"```json\n(.*?)\n```", guide, re.S):
    document = json.loads(sample)
    if "contract" in document:
        manifest.validate(document)
    if "schema_version" in document and "type" in document:
        validate("PublishEvent", document)
    if "ui" in document:
        ui.validate(document)


class Core(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, name, data):
        validate(name, data)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    def do_GET(self):
        module = self.headers["X-Panel-Module"]
        if self.headers["X-Panel-Token"] != "fixture":
            return self.send_error(401)
        if self.path == "/internal/self":
            return self.reply("Self", dict(id=module, contract=4, permissions=dict(
                granted=["stats:read"] if module == "metrics" else ["service:read", "service:redeploy"],
                pending=[], denied=[])))
        if self.path == "/internal/services":
            return self.reply("Services", {"items": [dict(id="abc", name="shop", image="shop:1",
                              mode="replicated", desired=1, running=1, healthy=True)]})
        if self.path == "/internal/stats":
            return self.reply("Stats", {"items": [dict(node="one", service="shop", stack="", slot=1,
                              cpu=8, mem=42, mem_limit=0, net_rx=0, net_tx=0, block_read=0, block_write=0)]})
        self.send_error(404)

    def do_POST(self):
        if self.headers["X-Panel-Token"] != "fixture":
            return self.send_error(401)
        if self.path == "/internal/services/abc/redeploy":
            return self.reply("Redeploy", dict(id="abc", service="shop", warnings=[]))
        if self.path == "/internal/ui/changed":
            validate("Changed", json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(204)
            self.end_headers()
            changed.set()
            return
        self.send_error(404)


def check(module, core, folder):
    instructions = Path(f"examples/{module}-module/README.md").read_text(encoding="utf-8")
    assert f"--label panel.module={module} " in instructions
    assert "--network" in instructions and "panel.module.name=" not in instructions
    binary = Path(folder) / (module + ".exe")
    subprocess.run(["go", "build", "-o", binary, "./examples/" + module + "-module"], check=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        addr = "127.0.0.1:" + str(sock.getsockname()[1])

    def request(path, data=None, token="fixture"):
        stamp = str(int(time.time()))
        message = f"v1\nann\noperator\n{stamp}\n{module}".encode()
        headers = {"X-Panel-Module": module, "X-Panel-Token": token, "X-Panel-User": "ann",
                   "X-Panel-Role": "operator", "X-Panel-Time": stamp, "Content-Type": "application/json",
                   "X-Panel-User-Sig": hmac.new(token.encode(), message, hashlib.sha256).hexdigest()}
        with urlopen(Request("http://" + addr + path, data, headers), timeout=5) as response:
            return json.load(response)

    env = dict(os.environ, ADDR=addr, PANEL_MODULE_NAME=module, PANEL_CORE_URL=core)
    with subprocess.Popen([binary], env=env) as process:
        try:
            for _ in range(100):
                try:
                    doc = request("/manifest")
                    break
                except OSError:
                    time.sleep(.05)
            else:
                raise RuntimeError("Module did not start")
            manifest.validate(doc)
            home = request("/")
            ui.validate(home)
            if module == "hello":
                try:
                    request("/action/redeploy", b'{"service":"abc"}', token="expired")
                except HTTPError as exc:
                    assert exc.code == 403
                else:
                    raise AssertionError("Hello accepted an unverified token")
                option = home["blocks"][-1]["fields"][0]["options"][0]
                assert option == {"label": "shop", "value": "abc"}
                assert request("/action/redeploy", b'{"service":"abc"}')["refresh"]
            else:
                tab = "/service?id=abc&name=shop&stack="
                ui.validate(request(tab))
                assert changed.wait(15), "Metrics never notified the panel"
                ui.validate(request("/"))
                doc = request(tab)
                ui.validate(doc)
                assert doc["blocks"][-1]["series"][0]["points"][-1][1] == 42
        finally:
            process.terminate()


changed = threading.Event()
with HTTPServer(("127.0.0.1", 0), Core) as server, tempfile.TemporaryDirectory() as folder:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for name in ("hello", "metrics"):
            check(name, f"http://127.0.0.1:{server.server_port}", folder)
    finally:
        server.shutdown()
