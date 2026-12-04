import asyncio
import os
import sys
import tempfile
import threading
import unittest
from importlib.util import find_spec
from pathlib import Path
from labstudio.server import make_server


@unittest.skipUnless(find_spec("mcp"), "Install requirements-mcp.txt to run the stdio integration test")
class AgentTest(unittest.TestCase):
    def test_stdio_client_queries_host_data(self):
        from mcp import ClientSession, StdioServerParameters
        from mcp.client.stdio import stdio_client
        with tempfile.TemporaryDirectory() as tmp:
            host = make_server(Path(tmp)/"studio.db", 0)
            host.store.save("filaments", {"name":"Olive", "material":"PETG", "color":"#508144"})
            host.store.save("devices", {"name":"Bench", "model":"A1"})
            host.store.save("preferences", {"name":"PETG supports", "category":"Supports", "notes":"Use a dedicated interface."})
            threading.Thread(target=host.serve_forever, daemon=True).start()
            async def check():
                config = StdioServerParameters(command=sys.executable, args=["-m","labstudio.agent"],
                    env={**os.environ, "LAB_STUDIO_PORT":str(host.server_port)})
                async with stdio_client(config) as streams, ClientSession(*streams) as client:
                    await client.initialize()
                    tools = (await client.list_tools()).tools
                    self.assertEqual(len(tools), 3)
                    for tool in tools:
                        self.assertTrue(tool.annotations.readOnlyHint)
                    for name, args, expected in [
                        ("find_filaments", {"query":"green","material":"PETG"}, "Olive"),
                        ("list_printers", {}, "Bench"),
                        ("find_print_preferences", {"query":"supports"}, "dedicated interface")
                    ]:
                        result = await client.call_tool(name, args)
                        self.assertFalse(result.isError)
                        self.assertIn(expected, str(result.content))
            try:
                asyncio.run(check())
            finally:
                host.shutdown()
                host.server_close()
