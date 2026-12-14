"""Grader tests against real gcc. Run with: python -m unittest"""
import json
from pathlib import Path
import shutil
import unittest

from grading.runner import grade

ROOT = Path(__file__).resolve().parent.parent
EXERCISES = {item["id"]: item for item in json.loads((ROOT / "exercises.json").read_text())}

FIRST_WORD = r'''#include <unistd.h>

int main(int argc, char **argv)
{
	int i = 0;

	if (argc == 2)
	{
		while (argv[1][i] == ' ' || argv[1][i] == '\t')
			i++;
		while (argv[1][i] && argv[1][i] != ' ' && argv[1][i] != '\t')
			write(1, &argv[1][i++], 1);
	}
	write(1, "\n", 1);
	return (0);
}
'''

STRDUP = r'''#include <stdlib.h>

char *ft_strdup(char *src)
{
	int len = 0;
	char *copy;

	while (src[len])
		len++;
	copy = malloc(len + 1);
	if (!copy)
		return (NULL);
	copy[len] = '\0';
	while (len--)
		copy[len] = src[len];
	return (copy);
}
'''


@unittest.skipUnless(shutil.which("gcc") and shutil.which("nm"), "gcc and nm are required")
class GraderTest(unittest.TestCase):
    def check(self, exercise_id, code):
        item = EXERCISES[exercise_id]
        return grade(item, {item["files"][0]: code})

    def test_program_passes(self):
        self.assertEqual(self.check("first_word", FIRST_WORD), {"status": "PASS"})

    def test_function_passes(self):
        result = self.check("ft_strlen", "int ft_strlen(char *s) { int i = 0; while (s[i]) i++; return i; }\n")
        self.assertEqual(result, {"status": "PASS"})

    def test_wrong_output_fails(self):
        result = self.check("ft_strlen", "int ft_strlen(char *s) { (void)s; return 0; }\n")
        self.assertEqual(result["detail"], "Test failed")

    def test_compile_error_reports_diagnostics(self):
        result = self.check("ft_strlen", "int ft_strlen(char *s) { int unused; return 0 }\n")
        self.assertEqual(result["detail"], "Compilation error")
        self.assertIn("ft_strlen.c:1:", result["diagnostics"])

    def test_forbidden_function(self):
        code = "#include <string.h>\nint ft_strlen(char *s) { return (int)strlen(s); }\n"
        result = self.check("ft_strlen", code)
        self.assertEqual(result["detail"], "Forbidden function or external symbol")
        self.assertIn("strlen", result["diagnostics"])

    def test_infinite_loop_times_out(self):
        result = self.check("ft_strlen", "int ft_strlen(char *s) { (void)s; for (;;) {} }\n")
        self.assertEqual(result["got"], "Timed out (2 seconds)")

    def test_crash_is_reported(self):
        code = "int ft_strlen(char *s) { (void)s; return *(volatile int *)0; }\n"
        self.assertTrue(self.check("ft_strlen", code)["got"].startswith("Crashed"))

    def test_malloc_exercise_passes(self):
        self.assertEqual(self.check("ft_strdup", STRDUP), {"status": "PASS"})


if __name__ == "__main__":
    unittest.main()
