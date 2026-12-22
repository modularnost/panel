"""Generate the public contracts. Without --write, check committed copies."""
import json
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
output = root / "api/modules"
dialect = "https://json-schema.org/draft/2020-12/schema"
string = {"type": "string"}
text = dict(string, pattern=r"\S")
boolean = {"type": "boolean"}
number = {"type": "number"}
integer = {"type": "integer"}
labels = {"type": "object", "additionalProperties": string}


def array(item, **limits):
    return {"type": "array", "items": item, **limits}


def obj(keys="", **props):
    return {"type": "object", "properties": props, "required": keys.split(),
            "additionalProperties": False}


def ref(name):
    return {"$ref": "#/components/schemas/" + name}


def publish(name, spec):
    path = output / (name + ".json")
    data = json.dumps(spec, indent=2, sort_keys=True) + "\n"
    if "--write" in sys.argv:
        output.mkdir(exist_ok=True)
        path.write_text(data, encoding="utf-8", newline="\n")
    elif path.read_text(encoding="utf-8") != data:
        raise SystemExit(f"Stale {path}. Run python scripts/module_specs.py --write")


def version(file, key):
    source = (root / f"internal/modules/{file}.go").read_text(encoding="utf-8")
    return int(re.search(rf"\b{key}\s*=\s*(\d+)", source)[1])


contract = version("modules", "ContractVersion")
ui = version("page", "UIVersion")
grants = array(dict(string, pattern="^[a-z][a-z0-9_-]*(:[a-z][a-z0-9_-]*)+$"), uniqueItems=True)
page = dict(string, pattern=r"^/(?!.*(?:[?#\\%;]|\.\.(?:/|$)|[\x00-\x1f])).*$")
contribution = obj("slot title path", slot={"enum": ["nav", "service.tab", "services.action"]},
                   title=text, path=page, role={"enum": ["viewer", "operator", "admin"]}, match=labels)
contribution["allOf"] = [{
    "if": {"properties": {"path": {"pattern": r"^/ui(?:/|$)"}}},
    "then": {"properties": {"path": dict(string, pattern=r"^/ui(?:/(?!\.{1,2}(?:/|$))[^/?#\\%;\x00-\x1f]+)*$")}}
}]
event_type = dict(string, pattern=r"^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$", maxLength=96)
declaration = obj("type title", type=event_type, title=text)
manifest = obj("contract name version", contract={"const": contract}, name=text, version=text,
               events=array(declaration, uniqueItems=True),
               description=string, permissions=obj(required=grants, optional=grants),
               contributions=array(contribution))
publish("manifest.schema", {"$schema": dialect, **manifest})

options = array(obj("value", value=string, label=string))
fields = []
for kind, value in {"text": string, "select": string, "textarea": string, "password": False,
                    "number": number, "switch": boolean, "multiselect": array(string)}.items():
    required = "name" if kind == "text" else "name type"
    props = {"name": text, "label": string, "type": {"const": kind}, "value": value,
             "description": string, "placeholder": string, "required": boolean}
    if kind in ("select", "multiselect"):
        required += " options"
        props["options"] = options
    fields.append(obj(required, **props))

action = dict(string, pattern=r"^/action/[^?#\\%;]+$")
series = obj("name points", name=string, points=array(array(number, minItems=2, maxItems=2), maxItems=2000))
blockref = {"$ref": "#/$defs/block"}
fieldref = {"$ref": "#/$defs/field"}
children = array(blockref, maxItems=200)
blocks = []
for kind, required, props in [
    ("form", "fields action", dict(fields=array(fieldref, maxItems=50), action=action)),
    ("button", "label action", dict(label=text, action=action, values=labels)),
    ("chart", "series", dict(series=array(series, maxItems=8))),
    ("table", "columns rows", dict(columns=array({"type": "object"}), rows=array({"type": "object"}))),
    ("choice", "param options", dict(param=text, options=options)),
    ("text", "text", dict(text=string)), ("heading", "text", dict(text=string)),
    ("banner", "text", dict(text=string)), ("stat", "label value", dict(label=string, value={"type": ["string", "number"]})),
    ("meter", "value max", dict(value=number, max=number)), ("facts", "items", dict(items=array({"type": "object"}))),
    ("code", "text", dict(text=string)), ("link", "text href", dict(text=string, href={"type": "object"})),
    ("group", "children", dict(children=True)), ("row", "children", dict(children=True)),
    ("collapse", "label children", dict(label=text, children=True)),
    ("divider", "", {}), ("badge", "text", dict(text=string, tone={"enum": ["ok", "bad"]})),
]:
    block = obj("type " + required, type={"const": kind}, **props)
    del block["additionalProperties"]
    if kind == "text":
        block["not"] = {"required": ["name"]}
    if kind == "form":
        block["not"] = {"required": ["children"]}
    blocks.append(block)
blocks.append({"allOf": [fieldref, {"required": ["type"]}]})
composed = obj("type children", type={"const": "form"}, children=True)
blocks.append(composed)
publish("ui.schema", {"$schema": dialect, "$defs": {"field": {"oneOf": fields}, "block": {"properties": {"children": children}, "oneOf": blocks}},
                      **obj("ui blocks", ui={"const": ui}, blocks=children)})

canonical = dict(string, pattern=r"^/(?:((?!\.{1,2}(?:/|$))[^/?#\\%;\x00-\x1f]+)(?:/(?!\.{1,2}(?:/|$))[^/?#\\%;\x00-\x1f]+)*)?$")
publish("action.schema", {"$schema": dialect, **obj(message=string, refresh=boolean,
    navigate=obj("path", path=canonical, query=labels),
    error=obj(message=string, fields=labels))})

panel = json.loads((root / "api/openapi.json").read_text(encoding="utf-8"))["components"]["schemas"]
schemas = {k: panel[k] for k in ("Service", "Redeploy", "Problem", "ProblemBody")}
source = dict(string, pattern=r"^(core|module:[a-z][a-z0-9-]{0,62})$")
payload = dict(type=event_type, schema_version=dict(integer, minimum=1, maximum=2147483647),
               data={"type": "object"})
schemas.update(
    EventType=obj("type title source", type=event_type, title=text, source=source),
    EventTypes=obj("items", items=array(ref("EventType"))),
    PublishEvent=obj("type schema_version data", **payload),
    Event=obj("id time source type schema_version data", id=dict(integer, minimum=1),
              time=dict(string, format="date-time"), source=source, **payload),
    EventPage=obj("items cursor", items=array(ref("Event"), maxItems=64), cursor=dict(integer, minimum=0)))
schemas["ProblemBody"]["properties"]["fields"] = labels
schemas["Redeploy"]["properties"]["id"] = text
schemas["Redeploy"]["required"].append("id")
stats = dict(node=string, service=string, stack=string, slot=integer, cpu=number, mem=integer,
             mem_limit=integer, net_rx=integer, net_tx=integer, block_read=integer, block_write=integer)
schemas.update(
    Self=obj("id contract permissions", id=text, contract={"const": contract},
             permissions=obj("granted pending denied", granted=grants, pending=grants, denied=grants)),
    Services=obj("items", items=array(ref("Service"))),
    Stats=obj("items", items=array(ref("TaskStats"))),
    TaskStats=obj(" ".join(stats), **stats, err=string, partial=boolean),
    Create=obj("name image", name=text, image=text, env=array(string), labels=labels,
               replicas=dict(integer, minimum=0)),
    Created=obj("id name", id=text, name=text),
    Image=obj("tag", tag=dict(string, pattern="^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$")),
    Changed=obj("path", path=page), Settings={"type": "object"}, Secret=obj("value", value=string))
operations = {
    "GET /events/types": (None, "EventTypes"), "GET /events": (None, "EventPage"),
    "POST /events": ("PublishEvent", "Event"),
    "GET /self": (None, "Self"), "GET /stats": (None, "Stats"),
    "GET /services": (None, "Services"), "GET /services/{id}": (None, "Service"),
    "POST /services": ("Create", "Created"), "POST /services/{id}/redeploy": (None, "Redeploy"),
    "PUT /services/{id}/image": ("Image", "Redeploy"), "POST /ui/changed": ("Changed", None),
    "GET /settings": (None, "Settings"), "PUT /settings": ("Settings", None),
    "GET /secrets/{secret}": (None, "Secret"), "PUT /secrets/{secret}": ("Secret", None),
    "DELETE /secrets/{secret}": (None, None),
}


def content(name):
    return {"application/json": {"schema": ref(name)}}


routes = (root / "internal/web/web.go").read_text(encoding="utf-8")
permissions = dict(re.findall(r'"([A-Z]+ /internal/[^"]+)", s.moduleAuth\("([^"]*)"', routes))
for methods, path, perm in re.findall(r'for _, method := range \[\]string{([^}]+)} \{\s+mux.HandleFunc\(method\+" (/internal/[^"]+)", s.moduleAuth\("([^"]*)"', routes):
    for method in json.loads("[" + methods + "]"):
        permissions[method + " " + path] = perm
paths = {}
for route, perm in permissions.items():
    method, path = route.replace("/internal/", "/").split()
    request, response = operations.pop(method + " " + path)
    status = "204" if not response else "201" if response in ("Created", "Event") else "200"
    success = {"description": "Success"}
    if response:
        success["content"] = content(response)
    op = {"description": "Requires " + perm if perm else "Authenticated installation",
          "responses": {status: success, "default": {"description": "Error", "content": content("Problem")}}}
    if request:
        op["requestBody"] = {"required": True, "content": content(request)}
    if "{" in path:
        op["parameters"] = [{"name": "id" if "{id}" in path else "secret", "in": "path",
                             "required": True, "schema": text}]
    if path == "/stats":
        op["parameters"] = [{"name": k, "in": "query", "schema": string} for k in ("service", "page_interest")]
    if path == "/events" and method == "GET":
        op["parameters"] = [
            {"name": "cursor", "in": "query", "description": "Exclusive lower bound. Omit to read retained history.",
             "schema": dict(integer, minimum=0, format="int64")},
            {"name": "wait", "in": "query", "description": "Maximum wait in seconds",
             "schema": dict(integer, minimum=0, maximum=30, default=0)}]
        op["responses"]["410"] = {"description": "Expired cursor", "content": content("Problem")}
    paths.setdefault(path, {})[method.lower()] = op
if operations:
    raise SystemExit(f"Missing module routes: {operations}")
auth = {k: {"type": "apiKey", "in": "header", "name": "X-Panel-" + k} for k in ("Module", "Token")}
publish("openapi", {"openapi": "3.1.0", "info": {"title": "Panel module API", "version": str(contract)},
                    "servers": [{"url": "/internal"}], "security": [{"Module": [], "Token": []}],
                    "paths": paths, "components": {"securitySchemes": auth, "schemas": schemas}})
