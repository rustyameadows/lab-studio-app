"""Optional offline barcode reader for browsers without BarcodeDetector."""

from time import monotonic

from .store import decode_photo


def scan_label(value):
    photo = decode_photo(value)
    if photo is None:
        raise ValueError("Choose a label photo.")
    try:
        import gi

        gi.require_version("Gst", "1.0")
        from gi.repository import GLib, Gst
    except (ImportError, ValueError):
        return None
    Gst.init(None)
    try:
        pipeline = Gst.parse_launch(
            "appsrc name=picture caps=image/jpeg ! jpegdec ! videoconvert ! "
            "video/x-raw,format=I420 ! zbar message=true ! fakesink sync=false"
        )
    except GLib.Error:
        return None
    try:
        pipeline.set_state(Gst.State.PLAYING)
        source = pipeline.get_by_name("picture")
        source.emit("push-buffer", Gst.Buffer.new_wrapped(photo))
        source.emit("end-of-stream")
        bus = pipeline.get_bus()
        until = monotonic() + 2
        while (remaining := until - monotonic()) > 0:
            message = bus.timed_pop_filtered(
                int(remaining * Gst.SECOND),
                Gst.MessageType.ELEMENT | Gst.MessageType.EOS | Gst.MessageType.ERROR,
            )
            if not message or message.type != Gst.MessageType.ELEMENT:
                break
            record = message.get_structure()
            if record and record.get_name() == "barcode":
                return record.get_string("symbol")
        return None
    finally:
        pipeline.set_state(Gst.State.NULL)
