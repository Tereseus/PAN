"""pool_service.py - THE COMPUTE POOL'S JOB QUEUE (Kali cluster, 2026-12-09). Runs on the PAN hub at 127.0.0.1:7810.

The owner, 12/09: a pool of computers (his, then friends', later strangers') that PAN lends to jobs. ΠAN owns the machines side
(identity, the owner's rules, the sandboxed runner in pan-client/job-runner.js); this is the job side: queue, matching, inputs.

ΠAN forwards everything under the hub's /api/v1/pool/* here with /api/v1/pool removed (X-Device-Id kept). Machines only reach /pull
after ΠAN checked their switch (jobs_allowed) and rules (hours, idle, battery).

  POST /jobs                       {kind, needs?, args, inputs?:{name: input_id}, priority?, asked_by?, prefer?:[device_id]} -> {id}
  POST /inputs?name=<n>            body = the file -> {input_id, path}   (inputs are served back as GET /inputs/<input_id>/<n>)
  GET  /jobs[?state=]  GET /jobs/<id>   POST /jobs/<id>/cancel
  POST /pull  {device_id, kinds, machine}          -> {job:null} | {job:{id, kind, inputs:{name:"/api/v1/pool/inputs/..."}, args}}
  POST /jobs/<id>/beat {device_id}                  -> {cancel: bool}
  POST /jobs/<id>/done {device_id, rc, why, secs, outputs, log_tail}
  GET  /health

A running job with no beat for 150 s goes back to the queue (max 3 tries). Matching = kind supported + the machine's newest status
meets `needs` (ram_gb, gpu_vram_gb, tools, data, desktop_session). Rules for WHO may lend are ΠAN's, not ours.
"""
import json, os, re, sqlite3, sys, threading, time, uuid
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

ROOT = os.environ.get("POOL_ROOT", os.path.join(os.path.expanduser("~"), "woe_pool"))
PORT = int(os.environ.get("POOL_PORT", "7810"))
INPUTS = os.path.join(ROOT, "inputs")
os.makedirs(INPUTS, exist_ok=True)
DB = os.path.join(ROOT, "pool.db")
LOCK = threading.Lock()
KINDS = {"godot_look", "ffmpeg_encode"}
BEAT_LOST_S = 150
MAX_TRIES = 3


def db():
    c = sqlite3.connect(DB, timeout=10)
    c.row_factory = sqlite3.Row
    return c


with db() as c:
    c.execute("""CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT, needs TEXT, args TEXT, inputs TEXT, priority INT,
        asked_by TEXT, prefer TEXT, state TEXT, device TEXT, tries INT DEFAULT 0, created REAL, started REAL, beat REAL, ended REAL,
        cancel INT DEFAULT 0, result TEXT)""")


def row(r):
    d = dict(r)
    for k in ("needs", "args", "inputs", "prefer", "result"):
        d[k] = json.loads(d[k]) if d.get(k) else None
    return d


def fits(needs, m):
    """Does the machine's newest status (ΠAN heartbeat) meet the job's needs? Unknown status = no."""
    if not m:
        return False, "no status"
    n = needs or {}
    if n.get("ram_gb") and (m.get("ram_free_gb") or 0) < n["ram_gb"]:
        return False, "ram"
    if n.get("gpu_vram_gb"):
        best = max([g.get("vram_free_gb") or 0 for g in m.get("gpus") or []] or [0])
        if best < n["gpu_vram_gb"]:
            return False, "vram"
    for t in n.get("tools") or []:
        if not (m.get("tools") or {}).get(t):
            return False, "tool " + t
    for d in n.get("data") or []:
        if not any(x.get("name") == d and x.get("present") for x in m.get("data") or []):
            return False, "data " + d
    if n.get("desktop_session") and not m.get("desktop_session"):
        return False, "no desktop"
    return True, ""


def requeue_lost():
    now = time.time()
    with LOCK, db() as c:
        for r in c.execute("SELECT * FROM jobs WHERE state='running' AND beat < ?", (now - BEAT_LOST_S,)).fetchall():
            st = "failed" if r["tries"] >= MAX_TRIES else "queued"
            c.execute("UPDATE jobs SET state=?, device=NULL, result=? WHERE id=?",
                      (st, json.dumps({"why": "lost (no beat for %d s on %s)" % (BEAT_LOST_S, r["device"])}), r["id"]))


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _out(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def _json(self):
        try:
            return json.loads(self._body() or b"{}")
        except ValueError:
            return {}

    def do_GET(self):
        u = urlparse(self.path); p = u.path.rstrip("/")
        if p == "/health":
            return self._out(200, {"ok": True, "t": time.time()})
        m = re.fullmatch(r"/inputs/([0-9a-f]{32})/([A-Za-z0-9._-]+)", p)
        if m:
            f = os.path.join(INPUTS, m.group(1), m.group(2))
            if not os.path.isfile(f):
                return self._out(404, {"error": "no such input"})
            size = os.path.getsize(f); start, end = 0, size - 1
            rg = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range") or "")
            if rg:
                start = int(rg.group(1)); end = int(rg.group(2)) if rg.group(2) else size - 1
            self.send_response(206 if rg else 200)
            self.send_header("Content-Type", "application/octet-stream"); self.send_header("Content-Length", str(end - start + 1))
            if rg:
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
            self.end_headers()
            with open(f, "rb") as fh:
                fh.seek(start); left = end - start + 1
                while left > 0:
                    b = fh.read(min(1 << 20, left))
                    if not b:
                        break
                    self.wfile.write(b); left -= len(b)
            return
        requeue_lost()
        if p == "/jobs":
            st = (parse_qs(u.query).get("state") or [None])[0]
            with db() as c:
                rs = c.execute("SELECT * FROM jobs" + (" WHERE state=?" if st else "") + " ORDER BY created DESC LIMIT 200",
                               (st,) if st else ()).fetchall()
            return self._out(200, {"jobs": [row(r) for r in rs]})
        m = re.fullmatch(r"/jobs/([0-9a-z_-]+)", p)
        if m:
            with db() as c:
                r = c.execute("SELECT * FROM jobs WHERE id=?", (m.group(1),)).fetchone()
            return self._out(200 if r else 404, row(r) if r else {"error": "no such job"})
        return self._out(404, {"error": "unknown path"})

    def do_POST(self):
        u = urlparse(self.path); p = u.path.rstrip("/")
        if p == "/inputs":
            name = (parse_qs(u.query).get("name") or ["input"])[0]
            if not re.fullmatch(r"[A-Za-z0-9._-]+", name):
                return self._out(400, {"error": "bad name"})
            iid = uuid.uuid4().hex; d = os.path.join(INPUTS, iid); os.makedirs(d)
            n = int(self.headers.get("Content-Length") or 0)
            with open(os.path.join(d, name), "wb") as fh:
                while n > 0:
                    b = self.rfile.read(min(1 << 20, n))
                    if not b:
                        break
                    fh.write(b); n -= len(b)
            return self._out(200, {"input_id": iid, "path": "/api/v1/pool/inputs/%s/%s" % (iid, name)})
        j = self._json()
        if p == "/jobs":
            if j.get("kind") not in KINDS:
                return self._out(400, {"error": "kind must be one of %s" % sorted(KINDS)})
            jid = time.strftime("%m%d%H%M%S") + "-" + uuid.uuid4().hex[:6]
            with LOCK, db() as c:
                c.execute("INSERT INTO jobs (id,kind,needs,args,inputs,priority,asked_by,prefer,state,created) VALUES (?,?,?,?,?,?,?,?,?,?)",
                          (jid, j["kind"], json.dumps(j.get("needs") or {}), json.dumps(j.get("args") or {}), json.dumps(j.get("inputs") or {}),
                           int(j.get("priority") or 0), j.get("asked_by"), json.dumps(j.get("prefer") or []), "queued", time.time()))
            return self._out(200, {"id": jid})
        if p == "/pull":
            requeue_lost()
            dev, kinds, mach = j.get("device_id"), set(j.get("kinds") or []), j.get("machine") or {}
            with LOCK, db() as c:
                for r in c.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY priority DESC, created").fetchall():
                    d = row(r)
                    if d["kind"] not in kinds:
                        continue
                    if d["prefer"] and dev not in d["prefer"]:
                        continue
                    ok, _why = fits(d["needs"], mach)
                    if not ok:
                        continue
                    now = time.time()
                    c.execute("UPDATE jobs SET state='running', device=?, started=?, beat=?, tries=tries+1 WHERE id=?", (dev, now, now, d["id"]))
                    ins = {}
                    for k, v in (d["inputs"] or {}).items():
                        f = os.listdir(os.path.join(INPUTS, v))[0] if os.path.isdir(os.path.join(INPUTS, v)) else ""
                        ins[k] = "/api/v1/pool/inputs/%s/%s" % (v, f)
                    return self._out(200, {"job": {"id": d["id"], "kind": d["kind"], "inputs": ins, "args": d["args"]}})
            return self._out(200, {"job": None})
        m = re.fullmatch(r"/jobs/([0-9a-z_-]+)/(beat|done|cancel)", p)
        if m:
            jid, act = m.groups()
            with LOCK, db() as c:
                r = c.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
                if not r:
                    return self._out(404, {"error": "no such job"})
                if act == "cancel":
                    if r["state"] == "queued":
                        c.execute("UPDATE jobs SET state='cancelled', ended=? WHERE id=?", (time.time(), jid))
                    else:
                        c.execute("UPDATE jobs SET cancel=1 WHERE id=?", (jid,))
                    return self._out(200, {"ok": True})
                if r["device"] != j.get("device_id"):
                    return self._out(409, {"error": "job is not yours", "cancel": True})
                if act == "beat":
                    c.execute("UPDATE jobs SET beat=? WHERE id=?", (time.time(), jid))
                    return self._out(200, {"cancel": bool(r["cancel"])})
                why = j.get("why")
                # quit_hang after a picture is a look's normal end (the game hung quitting after its shot).
                ok_end = (not why) or (why == "quit_hang" and any(o.get("sent") and o.get("name", "").lower().endswith(".png") for o in j.get("outputs") or []))
                st = "done" if (j.get("rc") in (0, None) and ok_end) else ("queued" if why == "yielded" and r["tries"] < MAX_TRIES else "failed")
                c.execute("UPDATE jobs SET state=?, ended=?, result=?, device=CASE WHEN ?='queued' THEN NULL ELSE device END WHERE id=?",
                          (st, time.time(), json.dumps(j), st, jid))
                return self._out(200, {"ok": True, "state": st})
        return self._out(404, {"error": "unknown path"})


if __name__ == "__main__":
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    except OSError:
        sys.exit(0)   # already running (the keep-alive task starts us every 5 min)
    srv.serve_forever()
