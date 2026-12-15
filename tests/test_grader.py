"""Grader tests against real gcc. Run with: python -m unittest"""
import json
from pathlib import Path
import shutil
import unittest

from grading.runner import check, execute, grade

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
        self.assertEqual(result["detail"], "Timed out (2 seconds)")
        self.assertNotIn("got", result)

    def test_crash_is_reported(self):
        code = "int ft_strlen(char *s) { (void)s; return *(volatile int *)0; }\n"
        self.assertTrue(self.check("ft_strlen", code)["detail"].startswith("Crashed"))

    def test_malloc_exercise_passes(self):
        self.assertEqual(self.check("ft_strdup", STRDUP), {"status": "PASS"})


@unittest.skipUnless(shutil.which("gcc"), "gcc is required")
class ToolsTest(unittest.TestCase):
    def test_check_reports_errors_without_running(self):
        diagnostics = check(EXERCISES["ft_strlen"], {"ft_strlen.c": "int ft_strlen(char *s) { int x; return 0 }\n"})["diagnostics"]
        self.assertIn("ft_strlen.c:1:", diagnostics)
        self.assertIn("unused variable", diagnostics)

    def test_check_clean_source(self):
        source = {"ft_strlen.c": "int ft_strlen(char *s) { int i = 0; while (s[i]) i++; return i; }\n"}
        self.assertEqual(check(EXERCISES["ft_strlen"], source)["diagnostics"], "")

    def test_execute_program_with_arguments(self):
        result = execute(EXERCISES["first_word"], {"first_word.c": FIRST_WORD}, ["  hello world"])
        self.assertEqual((result["stage"], result["ok"], result["stdout"]), ("run", True, "hello\n"))

    def test_execute_function_with_scratch_main(self):
        scratch = '#include <stdio.h>\nint ft_strlen(char *s);\nint main(void) { printf("%d", ft_strlen("abcd")); return 0; }\n'
        source = {"ft_strlen.c": "int ft_strlen(char *s) { int i = 0; while (s[i]) i++; return i; }\n"}
        self.assertEqual(execute(EXERCISES["ft_strlen"], source, [], scratch)["stdout"], "4")

    def test_execute_reports_crash_and_compile_errors(self):
        crash = "int main(void) { return *(volatile int *)0; }\n"
        self.assertTrue(execute(EXERCISES["first_word"], {"first_word.c": crash}, [])["status"].startswith("Crashed"))
        broken = execute(EXERCISES["first_word"], {"first_word.c": "int main(void) { return 0 }\n"}, [])
        self.assertEqual(broken["stage"], "compile")


if __name__ == "__main__":
    unittest.main()
