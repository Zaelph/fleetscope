# Python | api.py | local JSON adapter and optional FastAPI entry point
import json
import os
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .ingestor import Ingestor, TelemetryPacket
from .tatarstan_network import GEOFENCES

engine = Ingestor()


def submit(body):
    if not isinstance(body, dict):
        raise TypeError("object required")
    data = dict(body)
    for field in ("event_time_utc", "received_at_utc"):
        data[field] = datetime.fromisoformat(data[field])
    packet = TelemetryPacket(**data)
    status = engine.ingest(packet)
    response = {"status": status}
    if status == "QUARANTINED":
        response["reasons"] = engine.telemetry_quarantine[packet.key][1]
    return response


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def reply(self, status, body):
        payload = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        if self.path == "/health":
            self.reply(200, {"status": "ok"})
        elif self.path == "/geofences":
            self.reply(200, GEOFENCES)
        else:
            self.reply(404, {"error": "unknown path"})

    def do_POST(self):
        if self.path != "/telemetry":
            return self.reply(404, {"error": "unknown path"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 65536:
                return self.reply(413, {"error": "invalid body size"})
            response = submit(json.loads(self.rfile.read(length)))
        except (TypeError, ValueError, KeyError, OverflowError, RecursionError):
            return self.reply(422, {"error": "invalid packet"})
        self.reply(200, response)


def create_app():
    from fastapi import FastAPI, HTTPException

    app = FastAPI(title="FleetScope")

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/geofences")
    def geofences():
        return GEOFENCES

    @app.post("/telemetry")
    def telemetry(body: dict):
        try:
            return submit(body)
        except (TypeError, ValueError, KeyError, OverflowError) as exc:
            raise HTTPException(422, "invalid packet") from exc

    return app


if __name__ == "__main__":
    host = os.getenv("FLEETSCOPE_HOST", "127.0.0.1")
    port = int(os.getenv("FLEETSCOPE_PORT", "8000"))
    with ThreadingHTTPServer((host, port), Handler) as server:
        server.serve_forever()
