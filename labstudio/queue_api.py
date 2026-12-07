import re

from .print_plate import MAX_FILE
from .store import Missing


def route(handler, device, path, method, params):
    links = handler.server.printers
    row = links.device(device)
    service = links.queue
    if not path and method == "GET":
        before = int(params.get("before", ["0"])[0])
        if not 0 <= before < 2**63:
            raise ValueError("Invalid history cursor.")
        return handler.reply(200, service.view(device, before))
    if path == ["spool"] and method == "POST":
        from .reusable_spools import prepare_plates

        name, blob, stats = prepare_plates(service.store, row, handler.body())
        return handler.reply(201, {"jobs": service.jobs.add(row, name, blob, stats)})
    if path == ["swatch"] and method == "POST":
        from .print_plate import prepare_swatch

        name, blob, stats = prepare_swatch(service.store, row, handler.body())
        return handler.reply(201, {"jobs": service.jobs.add(row, name, blob, stats)})
    if path == ["finish-demo"] and method == "POST" and links.demo:
        data = handler.body()
        with links.lock:
            status = links.get(device)
            if not status.get("token") or data.get("token") != status["token"]:
                from .store import Conflict

                raise Conflict("Read the current simulated job.")
            links.samples[device]["state"] = "FINISH"
            service.observe(row, links.get(device)["report"])
            return handler.reply(200, service.view(device))
    if not path and method == "POST":
        if handler.headers.get_content_type() != "application/octet-stream":
            raise ValueError("Upload a sliced 3MF file.")
        length = int(handler.headers.get("Content-Length", "0"))
        if not 0 < length <= MAX_FILE:
            raise ValueError("Choose a sliced 3MF up to 96 MiB.")
        filename = (
            params.get("name", ["Plate.gcode.3mf"])[0]
            .replace("\\", "/")
            .rsplit("/", 1)[-1]
        )
        blob = handler.rfile.read(length)
        if len(blob) != length:
            raise ValueError("The plate upload was interrupted.")
        ids = service.jobs.add(row, filename, blob)
        return handler.reply(201, {"jobs": ids})
    if len(path) == 2 and re.fullmatch(r"[1-9][0-9]{0,17}", path[0]):
        job, action = int(path[0]), path[1]
        if method == "GET" and action == "file":
            return handler.reply(
                200, service.artifact(device, job), "model/3mf", f"Lab-{job}.gcode.3mf"
            )
        if method == "POST":
            data = handler.body()
            if action == "start":
                service.start(device, job, data)
            elif action == "resolve":
                service.resolve(device, job, data.get("version"))
            elif action in ("remove", "next"):
                service.jobs.edit(device, job, data.get("version"), action)
            else:
                raise Missing()
            return handler.reply(200, service.view(device))
    raise Missing()
