"""Private fixtures. Expected strings are compared byte for byte."""
from itertools import product

PROGRAMS = {}
FUNCTIONS = {}
LONG = "a" * 4096 + "Z"
MIN, MAX = -(2**31), 2**31 - 1


def program(name, rows):
    PROGRAMS[name] = [(list(args), expected) for args, expected in rows]


def single(name, values, transform, exact=True):
    rows = [((), "\n"), *(([value], transform(value) + "\n") for value in values)]
    if exact:
        rows.append((("one", "two"), "\n"))
    program(name, rows)


single("first_word", ["", " \t ", " \tfirst\tsecond ", "only", LONG],
       lambda s: s.split()[0] if s.split() else "")
single("rev_print", ["", "a", "abc  !", "ab\ncd\t", LONG], lambda s: s[::-1])
single("repeat_alpha", ["", "aAbBzZ09!", LONG],
       lambda s: "".join(c * (ord(c.lower()) - 96) if c.isalpha() else c for c in s))


def rotate(s, offset):
    lower = "abcdefghijklmnopqrstuvwxyz"
    upper = lower.upper()
    return s.translate(str.maketrans(lower + upper,
                                    lower[offset:] + lower[:offset] + upper[offset:] + upper[:offset]))


for name, transform in [
    ("rot_13", lambda s: rotate(s, 13)), ("rotone", lambda s: rotate(s, 1)),
    ("ulstr", str.swapcase),
    ("alpha_mirror", lambda s: s.translate(str.maketrans(
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
        "zyxwvutsrqponmlkjihgfedcbaZYXWVUTSRQPONMLKJIHGFEDCBA"))),
]:
    single(name, ["", "AzZaMmNn-123\t!", LONG], transform)

program("fizzbuzz", [((), "".join(
    {0: "fizzbuzz", 3: "fizz", 6: "fizz", 9: "fizz", 12: "fizz",
     5: "buzz", 10: "buzz"}.get(n % 15, str(n)) + "\n" for n in range(1, 101)))])
program("search_and_replace", [
    ((), "\n"), (("abc", "a"), "\n"), (("abc", "ab", "x"), "\n"),
    (("abc", "", "x"), "\n"), (("abc", "a", "yz"), "\n"),
    (("", "a", "b"), "\n"), (("banana", "a", "o"), "bonono\n"),
    (("ABC", "a", "z"), "ABC\n"), ((LONG, "a", "b"), "b" * 4096 + "Z\n"),
])
single("camel_to_snake", ["", "one", "myURL", "helloWorld", LONG],
       lambda s: "".join("_" + c.lower() if c.isupper() else c for c in s))
single("snake_to_camel", ["", "one", "one_a_z", "hello_world", "a" * 4096 + "_x"],
       lambda s: s.split("_")[0] + "".join(w.capitalize() for w in s.split("_")[1:]))
single("last_word", ["", " \t ", "a", "a \t bc \t", LONG],
       lambda s: s.split()[-1] if s.split() else "")
program("do_op", [
    ((), "\n"), (("1", "+"), "\n"), ((str(MIN), "+", "0"), f"{MIN}\n"),
    ((str(MAX), "-", "1"), f"{MAX-1}\n"), (("-30", "*", "-4"), "120\n"),
    (("-7", "/", "3"), "-2\n"), (("7", "/", "-3"), "-2\n"),
    (("-7", "%", "3"), "-1\n"), (("7", "%", "-3"), "1\n"),
    (("0", "*", str(MAX)), "0\n"),
])
pairs = [("", ""), ("", "abc"), ("abc", ""), ("abac", "bbeda"), ("aabb", "aba"),
         ("aab", "za1a2b"), ("abc", "bac"), ("a\tA!", "a!\tA"), (LONG, LONG + "x")]
for name in ["inter", "union", "wdmatch", "hidenp"]:
    rows = [((), "\n"), (("one",), "\n")]
    for a, b in pairs:
        if name == "inter":
            expected = "".join(dict.fromkeys(c for c in a if c in b))
        elif name == "union":
            expected = "".join(dict.fromkeys(a + b))
        else:
            haystack = iter(b)
            matched = all(c in haystack for c in a)
            expected = ("1" if matched else "0") if name == "hidenp" else (a if matched else "")
        rows.append(((a, b), expected + "\n"))
    program(name, rows)

single("epur_str", ["", " \t ", "\tone\t two   three ", LONG], lambda s: " ".join(s.split()))
single("expand_str", ["", " \t ", "\tone\t two   three ", LONG], lambda s: "   ".join(s.split()))
single("rev_wstr", ["", "one", "a b b cc", LONG + " bye"],
       lambda s: " ".join(reversed(s.split())))
single("rostring", ["", " \t ", "\tone\t two three ", LONG + " bye"],
       lambda s: " ".join(s.split()[1:] + s.split()[:1]), exact=False)
PROGRAMS["rostring"].append((["a b", "c"], "b a\n"))
single("print_hex", ["0", "9", "255", "4096", str(MAX)], lambda s: format(int(s), "x"))
program("add_prime_sum", [
    ((), "0\n"), (("one", "two"), "0\n"), (("0",), "0\n"), (("-5",), "0\n"),
    (("1",), "0\n"), (("2",), "2\n"), (("10",), "17\n"), (("47",), "328\n"),
])
single("tab_mult", ["1", "19", "238609294"],
       lambda s: "\n".join(f"{n} x {s} = {n * int(s)}" for n in range(1, 10)), exact=False)
program("paramsum", [((), "0\n"), (("",), "1\n"), (("a", "b", ""), "3\n"),
                     (tuple("x" for _ in range(111)), "111\n")])
program("pgcd", [((), "\n"), (("7",), "\n"), (("42", "12"), "6\n"),
                 (("1", str(MAX)), "1\n"), (("65536", "4096"), "4096\n"),
                 ((str(MAX), str(MAX)), f"{MAX}\n")])
for name in ["str_capitalizer", "rstr_capitalizer"]:
    program(name, [
        ((), "\n"), (("",), "\n"),
        (("  AAb\tX yZ 123 __AB", "mIxEd"), "  Aab\tX Yz 123 __ab\nMixed\n"
         if name == "str_capitalizer" else "  aaB\tX yZ 123 __aB\nmixeD\n"),
        ((LONG,), ("A" + "a" * 4095 + "z\n") if name == "str_capitalizer" else LONG + "\n"),
    ])
PROGRAMS["rstr_capitalizer"].append((["But..."], "but...\n"))
program("fprime", [
    ((), "\n"), (("2", "3"), "\n"), (("1",), "1\n"), (("2",), "2\n"),
    (("64",), "2*2*2*2*2*2\n"), (("749",), "7*107\n"), (("9539",), "9539\n"),
    (("223092870",), "2*3*5*7*11*13*17*19*23\n"),
])


def literal(value):
    return '"' + "".join(chr(byte) if 32 <= byte < 127 and byte not in (34, 92, 63)
                         else f"\\{byte:03o}" for byte in value.encode("utf-8")) + '"'


def function(name, declaration, rows):
    FUNCTIONS[name] = (declaration, list(rows))


def expressions(name, declaration, fmt, rows):
    function(name, declaration, (
        (args, f'printf("{fmt}", {name}({args}));', str(expected)) for args, expected in rows
    ))


strings = ["", "a", "abababa", "hello\t!", "Az\n9", LONG]
expressions("ft_strlen", "int ft_strlen(char *);", "%d",
            [(literal(s), len(s)) for s in strings])
expressions("ft_atoi", "int ft_atoi(const char *);", "%d", [
    (literal(s), expected) for s, expected in [
        ("", 0), (" \t\r\v\f\n-42trailing", -42), ("+17", 17), ("  0008x", 8),
        ("--8", 0), ("+ 8", 0), ("oops", 0), (" \t\n", 0), ("-000", 0),
        (str(MIN), MIN), (str(MAX), MAX),
    ]
])
for name, declaration, operation in [
    ("is_power_of_2", "int is_power_of_2(unsigned int);", lambda n: int(n != 0 and n & (n - 1) == 0)),
    ("reverse_bits", "unsigned char reverse_bits(unsigned char);", lambda n: int(f"{n:08b}"[::-1], 2)),
    ("swap_bits", "unsigned char swap_bits(unsigned char);", lambda n: (n >> 4) | ((n & 15) << 4)),
]:
    values = [0, 1, 2, 3, 16, 31, 128, 255, 2**31, 2**32-1] if name == "is_power_of_2" else [0, 1, 2, 15, 16, 66, 127, 128, 170, 255]
    expressions(name, declaration, "%d", [(str(n) + "U", operation(n)) for n in values])

function("print_bits", "void print_bits(unsigned char);",
         [(str(n), f"print_bits({n});", f"{n:08b}") for n in [0, 1, 2, 66, 127, 128, 170, 255]])
function("ft_swap", "void ft_swap(int *, int *);", [
    (f"{a}, {b}", f'int a = {a}, b = {b}; ft_swap(&a, &b); printf("%d,%d", a, b);', f"{b},{a}")
    for a, b in [(0, 0), (1, -3), (MIN, MAX), (-9, -18)]
] + [("same pointer", 'int a = 17; ft_swap(&a, &a); printf("%d", a);', "17")])

for name, declaration, body, transform in [
    ("ft_strcpy", "char *ft_strcpy(char *, char *);",
     'char d[8192]; memset(d, 42, sizeof d); char *r = ft_strcpy(d, s); '
     'printf("%d:%.*s:%d", r == d, (int)sizeof s, d, d[sizeof s-1] == 0 && d[sizeof s] == 42);',
     lambda s: "1:" + s + ":1"),
    ("ft_strrev", "char *ft_strrev(char *);",
     'char *r = ft_strrev(s); printf("%d:%s", r == s, s);', lambda s: "1:" + s[::-1]),
    ("ft_strdup", "char *ft_strdup(char *);",
     'char *r = ft_strdup(s); if (!r || r == s) { puts("invalid allocation"); break; } '
     'printf("%s", r); free(r);', lambda s: s),
]:
    function(name, declaration,
             [(repr(s), f"char s[] = {literal(s)}; " + body, transform(s)) for s in strings])

for name, select in [("ft_strspn", True), ("ft_strcspn", False), ("ft_strpbrk", False)]:
    rows = []
    for a, b in [*pairs, ("aaaaaaZ", "a"), ("bbbbZ", "Z"), ("abcd", "dc"), ("ab", "b")]:
        args = f"{literal(a)}, {literal(b)}"
        count = next((i for i, c in enumerate(a) if (c in b) != select), len(a))
        if name == "ft_strpbrk":
            body = f'const char s[] = {literal(a)}; const char *p = {name}(s, {literal(b)}); '
            body += 'printf("%td", p ? p - s : (ptrdiff_t)-1);'
            expected = count if count < len(a) else -1
        else:
            body = f'printf("%zu", {name}({args}));'
            expected = count
        rows.append((args, body, str(expected)))
    result_type = "char *" if name == "ft_strpbrk" else "size_t "
    function(name, f"{result_type}{name}(const char *, const char *);", rows)

function("ft_strcmp", "int ft_strcmp(char *, char *);", [
    (repr((a, b)), f'int n = ft_strcmp({literal(a)}, {literal(b)}); printf("%d", (n>0)-(n<0));',
     str((a > b) - (a < b)))
    for a, b in [*pairs, ("abc", "abcd"), ("z", "a"), ("é", "z"), (LONG, LONG[:-1] + "Y")]
])

function("putstr", "void ft_putstr(char *);", [
    (repr(s), f"ft_putstr({literal(s)});", s) for s in strings
])

expressions("lcm", "unsigned int lcm(unsigned int, unsigned int);", "%u",
            [("0, 0", 0), ("0, 34", 0), ("12, 0", 0), ("1, 7", 7), ("12, 18", 36),
             ("17, 19", 323), ("65536, 65536", 65536), ("UINT_MAX, 1", 2**32 - 1)])
expressions("ft_atoi_base", "int ft_atoi_base(const char *, int);", "%d", [
    (f"{literal(s)}, {b}", n) for s, b, n in [
        ("0", 2, 0), ("101101", 2, 45), ("-101", 2, -5), ("-fF", 16, -255),
        ("aBcD", 16, 43981), ("77", 8, 63), ("123", 4, 27),
        ("7fffffff", 16, MAX), ("-80000000", 16, MIN),
    ]
])


def ints(values):
    return ", ".join(map(str, values))


arrays = [[0], [-8, -2, -19], [MIN, MAX, 0, 0, -1], [3, 2, 1], [4, 4, 4, 1],
          list(range(64, -65, -1))]
function("max", "int max(int *, unsigned int);",
         [("NULL, 0", 'printf("%d", max(NULL, 0));', "0")] + [
             (str(values), f'int a[] = {{{ints(values)}}}; printf("%d", max(a, {len(values)}));',
              str(max(values))) for values in arrays
         ])
function("sort_int_tab", "void sort_int_tab(int *, unsigned int);", [
    ("empty array", 'int a = 17; sort_int_tab(&a, 0); printf("%d", a);', "17"),
] + [
    (str(values), f'int a[] = {{{ints(values)}}}; sort_int_tab(a, {len(values)}); '
     f'for (int i = 0; i < {len(values)}; ++i) printf("%d ", a[i]);',
     "".join(f"{n} " for n in sorted(values))) for values in arrays
])

for name in ["ft_range", "ft_rrange"]:
    rows = []
    for a, b in [(0, 0), (-3, -8), (-8, 2), (8, -2), (MIN, MIN+2), (MAX-2, MAX), (0, 64)]:
        numbers = list(range(a, b + 1)) if a <= b else list(range(a, b - 1, -1))
        if name == "ft_rrange":
            numbers.reverse()
        rows.append((f"{a}, {b}", f'int *p = {name}({a}, {b}); '
                     'if (!p) { puts("NULL"); break; } '
                     f'for (int i = 0; i < {len(numbers)}; ++i) printf("%d ", p[i]); free(p);',
                     "".join(f"{n} " for n in numbers)))
    function(name, f"int *{name}(int, int);", rows)

function("ft_itoa", "char *ft_itoa(int);", [
    (str(n), f'char *s = ft_itoa({n}); if (!s) {{ puts("NULL"); break; }} printf("%s", s); free(s);',
     str(n)) for n in [0, 1, -1, 10, -100001, 7777777, MIN, MAX]
])
function("ft_split", "char **ft_split(char *);", [
    (repr(s), f'char input[] = {literal(s)}; char **p = ft_split(input); if (!p) {{ puts("NULL"); break; }} '
     f'for (int i = 0; i < {len(s.split())}; ++i) {{ '
     'if (!p[i]) { puts("missing word"); return 0; } printf("[%s]", p[i]); free(p[i]); } '
     f'printf(":%d", p[{len(s.split())}] == NULL); free(p);',
     "".join(f"[{w}]" for w in s.split()) + ":1")
    for s in ["", " \t\n ", "one", "\tfoo   bar\nfoo\t", LONG + " bye"]
])

LIST = "typedef struct s_list { struct s_list *next; void *data; } t_list;\n"
function("ft_list_size", '#include "ft_list.h"\nint ft_list_size(t_list *);', [
    ("NULL", 'printf("%d", ft_list_size(NULL));', "0"),
    ("single node", 't_list n = {0}; printf("%d", ft_list_size(&n));', "1"),
    ("64 nodes", 't_list n[64] = {0}; for (int i = 0; i < 63; ++i) n[i].next = &n[i+1]; '
     'printf("%d", ft_list_size(n));', "64"),
])
function("ft_list_foreach", '#include "ft_list.h"\nvoid ft_list_foreach(t_list *, void (*)(void *));\n'
         'static void show(void *p) { printf("%d ", *(int *)p); *(int *)p = 99; }', [
    ("NULL", "ft_list_foreach(NULL, show);", ""),
    ("1 -> -2 -> 1", 'int a = 1, b = -2, c = 1; t_list z = {NULL, &c}, y = {&z, &b}, x = {&y, &a}; '
     'ft_list_foreach(&x, show); printf("|%d %d %d", a,b,c);', "1 -2 1 |99 99 99"),
])
function("ft_list_remove_if", LIST + 'void ft_list_remove_if(t_list **, void *, int (*)());\n'
         'static int same(void *a, void *b) { return strcmp(a,b); }', [
    ("empty list", 't_list *p = NULL; ft_list_remove_if(&p, "x", same); printf("%d", p == NULL);', "1"),
] + [
    (repr(words), 't_list *head = NULL; t_list **tail = &head; '
     f'char *words[] = {{{", ".join(literal(w) for w in words)}}}; '
     f'for (size_t i=0; i<{len(words)}; ++i) {{ *tail = malloc(sizeof **tail); '
     '(*tail)->data = words[i]; (*tail)->next = NULL; tail = &(*tail)->next; } '
     'ft_list_remove_if(&head, "x", same); while (head) { t_list *next = head->next; '
     'printf("[%s]", (char *)head->data); free(head); head = next; }',
     "".join(f"[{w}]" for w in words if w != "x"))
    for words in [["x", "x", "a", "x", "b", "x"], ["x", "x"], ["a", "b", "a"], ["x"]]
])

function("sort_list", '#include "list.h"\nt_list *sort_list(t_list *, int (*)(int,int));\n'
         'static int asc(int a,int b) { return a <= b; }\n'
         'static int desc(int a,int b) { return a >= b; }', [
    ("NULL", 'printf("%d", sort_list(NULL, asc) == NULL);', "1"),
] + [
    (f"{values}, {cmp}", f'int a[] = {{{ints(values)}}}; t_list n[{len(values)}]; '
     f'for (int i=0; i<{len(values)}; ++i) {{ n[i].data = a[i]; '
     f'n[i].next = i+1 < {len(values)} ? &n[i+1] : NULL; }} '
     f'for (t_list *p = sort_list(n, {cmp}); p; p=p->next) printf("%d ", p->data);',
     "".join(f"{n} " for n in sorted(values, reverse=(cmp == "desc"))))
    for values, cmp in product(arrays[:5], ["asc", "desc"])
])
function("flood_fill", 'typedef struct s_point { int x; int y; } t_point;\n'
         'void flood_fill(char **, t_point, t_point);', [
    ("single cell", 'char a[]="a"; char *p[]={a}; flood_fill(p,(t_point){1,1},(t_point){0,0}); puts(a);', "F\n"),
    ("cell already filled", 'char a[]="F"; char *p[]={a}; flood_fill(p,(t_point){1,1},(t_point){0,0}); puts(a);', "F\n"),
    ("diagonal separation", 'char a[]="aba", b[]="bab", c[]="aba"; char *p[]={a,b,c}; '
     'flood_fill(p,(t_point){3,3},(t_point){1,1}); puts(a); puts(b); puts(c);', "aba\nbFb\naba\n"),
    ("connected area from right edge", 'char a[]="aaaa", b[]="abba", c[]="aaba"; char *p[]={a,b,c}; '
     'flood_fill(p,(t_point){4,3},(t_point){3,2}); puts(a); puts(b); puts(c);', "FFFF\nFbbF\nFFbF\n"),
])
