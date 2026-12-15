"""API and exam-flow tests. Run with: python -m unittest"""
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
import unittest

from app import DEFAULT_MINUTES, create_app

STRLEN = {"ft_strlen.c": "int ft_strlen(char *s)\n{\n\tint i = 0;\n\twhile (s[i])\n\t\ti++;\n\treturn i;\n}\n"}
HAVE_TOOLS = shutil.which("gcc") and shutil.which("nm")


class AppTest(unittest.TestCase):
    def setUp(self):
        self.folder = TemporaryDirectory()
        self.path = Path(self.folder.name) / "progress.json"
        self.client = create_app(self.path).test_client()

    def tearDown(self):
        self.folder.cleanup()

    def test_ready_state_uses_default_duration(self):
        state = self.client.get("/api/state").json
        self.assertEqual(state["status"], "ready")
        self.assertEqual(state["duration"], DEFAULT_MINUTES)
        self.assertEqual(state["remaining"], DEFAULT_MINUTES * 60)

    def test_exercise_list_hides_private_fields(self):
        items = self.client.get("/api/exercises").json
        self.assertTrue(items)
        self.assertFalse(any("malloc" in item or "fixture" in item for item in items))
        kinds = {item["id"]: item["kind"] for item in items}
        self.assertEqual((kinds["ft_strlen"], kinds["first_word"]), ("function", "program"))

    def test_start_picks_one_exercise_per_level(self):
        state = self.client.post("/api/start", json={"minutes": 30}).json
        self.assertEqual(state["status"], "active")
        self.assertEqual(state["exercise"]["level"], 1)
        saved = json.loads(self.path.read_text())
        self.assertEqual(len(saved["exam"]["picks"]), state["total"])
        self.assertEqual(self.client.post("/api/start", json={"minutes": 30}).status_code, 409)

    def test_start_rejects_bad_duration(self):
        for minutes in (0, 1441, "60", 1.5):
            self.assertEqual(self.client.post("/api/start", json={"minutes": minutes}).status_code, 400)

    def test_draft_round_trip(self):
        context = {"mode": "practice", "exercise": "ft_strlen"}
        self.assertEqual(self.client.post("/api/editor", json=context).json, {})
        self.client.post("/api/draft", json={**context, "source": STRLEN})
        self.assertEqual(self.client.post("/api/editor", json=context).json, STRLEN)

    def test_draft_rejects_unknown_file(self):
        response = self.client.post("/api/draft", json={
            "mode": "practice", "exercise": "ft_strlen", "source": {"other.c": ""}})
        self.assertEqual(response.status_code, 400)

    def test_corrupt_progress_is_set_aside(self):
        self.path.write_text("{not json")
        client = create_app(self.path).test_client()
        self.assertEqual(client.get("/api/state").json["status"], "ready")
        self.assertEqual(len(list(self.path.parent.glob("progress.json.corrupt-*"))), 1)

    @unittest.skipUnless(HAVE_TOOLS, "gcc and nm are required")
    def test_practice_submission_is_recorded(self):
        response = self.client.post("/api/submit", json={
            "mode": "practice", "exercise": "ft_strlen", "source": STRLEN}).json
        self.assertEqual(response["result"]["status"], "PASS")
        history = self.client.get("/api/history").json
        self.assertEqual([entry["status"] for entry in history], ["PASS"])

    @unittest.skipUnless(HAVE_TOOLS, "gcc and nm are required")
    def test_run_and_check_endpoints(self):
        context = {"mode": "practice", "exercise": "ft_strlen", "source": STRLEN}
        scratch = '#include <stdio.h>\nint ft_strlen(char *s);\nint main(int c, char **v) { (void)c; printf("%d", ft_strlen(v[1])); return 0; }\n'
        run = self.client.post("/api/run", json={**context, "scratch": scratch, "args": ["hello"]}).json
        self.assertEqual(run["stdout"], "5")
        self.assertEqual(self.client.post("/api/check", json=context).json, {"diagnostics": ""})
        self.assertEqual(self.client.get("/api/history").json, [])

    def test_run_rejects_bad_input(self):
        context = {"mode": "practice", "exercise": "ft_strlen", "source": STRLEN}
        self.assertEqual(self.client.post("/api/run", json={**context, "args": "hello"}).status_code, 400)
        program = {"mode": "practice", "exercise": "first_word", "source": {}, "scratch": "int main(void){}"}
        self.assertEqual(self.client.post("/api/run", json=program).status_code, 400)


if __name__ == "__main__":
    unittest.main()
