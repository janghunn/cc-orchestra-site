#!/usr/bin/env python3
"""Compare the public HTML with a fresh build of the frozen site revision."""

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
from urllib.parse import unquote, urljoin

ROOT = Path(__file__).resolve().parent.parent
BASELINE = "993d62b"
SITE = "https://example.invalid/cc-orchestra-site/"
PAGES = ("", "cc-orch/", "cc-orch/workflow/", "cc-orch/guide/", "cc-doc/")
REDIRECTS = ("workflow/", "guide/")
VOID = set("area base br col embed hr img input link meta param source track wbr".split())
BLOCK = set("article aside br dd details div dl dt figcaption figure footer form h1 h2 h3 h4 h5 h6 "
            "header hr li main nav ol p section summary table td th tr ul".split())
GEOMETRY = set("d points x y x1 y1 x2 y2 width height cx cy r rx ry viewbox transform href xlink:href".split())
MEDIA_URLS = {
    "audio": ("src",),
    "embed": ("src",),
    "iframe": ("src",),
    "image": ("href", "xlink:href"),
    "img": ("src", "srcset"),
    "object": ("data",),
    "source": ("src", "srcset"),
    "track": ("src",),
    "video": ("src", "poster"),
}
NUMBER = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def normalize(value):
    return " ".join(value.split())


def build_baseline(output, revision=BASELINE):
    revision = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", revision + "^{commit}"],
        cwd=ROOT, text=True,
    ).strip()
    with tempfile.TemporaryDirectory(prefix="cc-baseline-source-") as scratch:
        with tempfile.TemporaryFile() as archive:
            subprocess.run(["git", "archive", revision], cwd=ROOT, stdout=archive, check=True)
            archive.seek(0)
            with tarfile.open(fileobj=archive) as source:
                source.extractall(scratch, filter="data")
        package = Path(scratch) / "package.json"
        if "astro" in json.loads(package.read_text()).get("devDependencies", {}):
            (Path(scratch) / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
        subprocess.run(
            ["node", "scripts/build.mjs", "--out", str(output.resolve())], cwd=scratch,
            env={**os.environ, "SITE_URL": SITE}, check=True, stdout=subprocess.DEVNULL,
        )
    return revision


@dataclass
class Element:
    tag: str
    attrs: dict = field(default_factory=dict)
    children: list = field(default_factory=list)
    parent: object = None

    def has_class(self, name):
        return name in self.attrs.get("class", "").split()

    def excluded(self):
        return self.tag in ("script", "style", "template", "symbol") or "hidden" in self.attrs

    def foreign(self):
        node = self.parent
        while node:
            if node.tag in ("svg", "math", "foreignobject", "desc", "title",
                            "mi", "mo", "mn", "ms", "mtext"):
                return node.tag in ("svg", "math")
            if node.tag == "annotation-xml":
                encoding = node.attrs.get("encoding", "")
                if encoding.isascii() and encoding.lower() in ("text/html", "application/xhtml+xml"):
                    return False
            node = node.parent
        return False

    def walk(self, visible=False, omit=()):
        if id(self) in omit or (visible and self.excluded()):
            return
        yield self
        # HTML template elements are in the document tree, but their children are inert.
        if self.tag == "template" and not self.foreign():
            return
        for child in self.children:
            if isinstance(child, Element):
                yield from child.walk(visible, omit)

    def text(self, omit=()):
        def chunks(node):
            if node.excluded():
                return
            if id(node) in omit:
                yield " "
                return
            if node.tag in BLOCK:
                yield " "
            for child in node.children:
                if isinstance(child, Element):
                    yield from chunks(child)
                else:
                    yield child
            if node.tag in BLOCK:
                yield " "
        return normalize("".join(chunks(self)))

    def section(self):
        node = self
        while node:
            if node.tag == "section" and "id" in node.attrs:
                return node.attrs["id"]
            node = node.parent
        return None


class Document(HTMLParser):
    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.root = Element("document")
        self.stack = [self.root]
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        parent = self.stack[-1]
        node = Element(tag, {key: value or "" for key, value in attrs}, parent=parent)
        parent.children.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def geometry(node, base):
    def value(key, raw):
        if key in ("href", "xlink:href"):
            return urljoin(base, raw)
        return re.sub(r"[\s,]+", " ", NUMBER.sub(
            lambda m: " " + format(float(m[0]), ".15g") + " ", raw,
        )).strip()

    return [
        node.tag,
        {key: value(key, raw) for key, raw in node.attrs.items() if key in GEOMETRY},
        [geometry(child, base) if isinstance(child, Element) else normalize(child)
         for child in node.children
         if ((child.tag != "template" or child.foreign()) if isinstance(child, Element) else normalize(child))],
    ]


def used_symbols(figure, symbols, base):
    resolved = {}

    def follow(nodes):
        for node in nodes:
            if node.tag != "use":
                continue
            href = node.attrs.get("href", node.attrs.get("xlink:href", ""))
            if not href.startswith("#"):
                continue
            name = unquote(href[1:])
            if name in resolved:
                continue
            symbol = symbols.get(name)
            # Record a reference before descending so cyclic sprites terminate.
            resolved[name] = geometry(symbol, base) if symbol else None
            if symbol:
                follow(symbol.walk())

    follow(figure.walk(visible=True))
    return [[name, shape] for name, shape in resolved.items()]


def identify(root):
    found = defaultdict(list)
    for node in root.walk():
        if "id" in node.attrs:
            found[node.attrs["id"]].append((node.tag, node.section()))
    return found


def head_records(root):
    return {
        "head/title": [node.text() for node in root.walk(visible=True) if node.tag == "title"
                       and node.parent.tag == "head"],
        "head/description": [normalize(node.attrs.get("content", "")) for node in root.walk(visible=True)
                             if node.tag == "meta" and node.attrs.get("name", "").lower() == "description"
                             and node.parent.tag == "head"],
    }


def body_content(node, name, base, omit=frozenset(), captions=frozenset()):
    elements = list(node.walk(visible=True, omit=omit))
    return {
        name + "/text": node.text(omit | captions),
        name + "/links": [[urljoin(base, n.attrs["href"]), n.text()]
                          for n in elements if n.tag == "a" and "href" in n.attrs],
        name + "/media": [
            [n.tag, {attr: (normalize(n.attrs[attr]) if attr == "srcset" else urljoin(base, n.attrs[attr]))
                     for attr in MEDIA_URLS[n.tag] if attr in n.attrs}, n.attrs.get("alt", "")]
            for n in elements if n.tag in MEDIA_URLS
        ],
    }


def records(root, route, *, baseline=False):
    base = SITE + route
    out = head_records(root)
    body = next((node for node in root.walk() if node.tag == "body"), None)
    if body is None:
        return out
    nodes = list(body.walk(visible=True))
    structures = [node for node in nodes if node.tag in ("figure", "table")]
    captions = {id(n) for figure in structures if figure.tag == "figure"
                for n in figure.walk(visible=True) if n.tag == "figcaption"}
    segments = []
    counts = Counter()
    for node in nodes:
        if node.tag in ("header", "footer") and node.section() is None:
            name = node.tag
        elif node.has_class("sn-sub"):
            name = "sub-bar"
        elif node.tag == "section" and "id" in node.attrs:
            name = "#" + node.attrs["id"]
        elif node.tag == "a" and node.attrs.get("href") == "#main" and node.parent.tag == "body":
            name = "skip link"
        else:
            continue
        counts[name] += 1
        segments.append((name if counts[name] == 1 else f"{name} [{counts[name]}]", node))

    segment_ids = {id(node) for _, node in segments}
    out.update(body_content(body, "body", base, segment_ids, captions))
    for name, node in segments:
        out.update(body_content(node, name, base, segment_ids - {id(node)}, captions))

    # The text records already include visually hidden suffixes. An explicit
    # aria-label takes precedence for the static accessible name.
    out["language link name"] = [
        normalize(node.attrs.get("aria-label", "")) or node.text()
        for node in nodes if "data-lang-link" in node.attrs or node.attrs.get("data-pk") == "lang-link"
    ]
    if baseline:
        out["language link runtime name"] = out["language link name"]
    else:
        controls = next((node.attrs for node in root.walk() if "data-site-controls" in node.attrs), {})
        name = normalize(controls.get("data-other-name", ""))
        label = normalize(controls.get("data-other-label", ""))
        runtime_name = f"{name} ({label})" if name and label else None
        out["language link runtime name"] = [
            runtime_name for node in root.walk()
            if node.tag == "a" and node.attrs.get("data-pk") == "lang-link"
        ]
    out["theme labels"] = [
        [node.text(), *(normalize(node.attrs.get(key, "")) for key in
                        ("aria-label", "data-label-to-dark", "data-label-to-light"))]
        for node in nodes
        if "data-theme-toggle" in node.attrs or node.attrs.get("data-pk") == "theme-toggle"
    ]
    symbols = {node.attrs["id"]: node for node in root.walk() if node.tag == "symbol" and "id" in node.attrs}
    for i, node in enumerate(structures):
        if node.tag == "figure":
            key = node.attrs.get("id", str(i))
            out[f"figure #{key}/captions"] = [n.text() for n in node.walk(visible=True) if n.tag == "figcaption"]
            out[f"figure #{key}/SVG"] = [geometry(n, base) for n in node.walk() if n.tag == "svg"]
            out[f"figure #{key}/symbols"] = used_symbols(node, symbols, base)
            out[f"figure #{key}/controller text"] = [
                [attr, normalize(n.attrs[attr])]
                for n in node.walk(visible=True)
                for attr in ("data-cap", "data-cap-idle", "data-cap-done", "data-lead", "data-label-run",
                             "data-label-pause", "data-label-on", "data-label-off")
                if attr in n.attrs
            ]
        else:
            key = node.attrs.get("id", str(i))
            out[f"table #{key}/rows"] = [
                [[cell.tag, cell.text()] for cell in row.children
                 if isinstance(cell, Element) and cell.tag in ("th", "td")]
                for row in node.walk(visible=True) if row.tag == "tr"
            ]
    return out


def redirect(root, route):
    result = defaultdict(list)
    base = SITE + route
    for node in root.walk():
        attrs = node.attrs
        if node.tag == "html":
            result["lang"].append(attrs.get("lang"))
        elif node.tag == "meta" and attrs.get("name", "").lower() == "robots":
            result["robots"].append(attrs.get("content"))
        elif node.tag == "meta" and attrs.get("http-equiv", "").lower() == "refresh":
            match = re.fullmatch(r"\s*0\s*;\s*url\s*=\s*(\S+)\s*", attrs.get("content", ""), re.I)
            result["refresh"].append(urljoin(base, match[1]) if match else None)
        elif node.tag == "script":
            raw = "".join(c for c in node.children if isinstance(c, str))
            match = re.search(r"""location\.replace\(\s*(['"])(.*?)\1\s*\+\s*location\.search\s*\+\s*location\.hash\s*\)""", raw)
            result["script"].append(urljoin(base, match[2]) if match else None)
    out = {"redirect/" + name: value for name, value in result.items()}
    out.update(head_records(root))
    body = next((node for node in root.walk() if node.tag == "body"), None)
    if body is not None:
        out.update(body_content(body, "redirect/body", base))
    return out


def facts_in(route, source):
    names = dict(zip(PAGES, ("project.en", "en", "workflow.en", "guide.en", "doc.en")))
    lang = "ko" if route.startswith("ko/") else "en"
    name = names[route.removeprefix("ko/")]
    name = name[:-2] + lang
    copy = (source / "content" / (name + ".json")).read_text()
    facts = json.loads((source / "facts.json").read_text())
    result = {}
    for key in set(re.findall(r"\{\{f:([\w.-]+)\}\}", copy)):
        value = facts
        for part in key.split("."):
            value = value[int(part)] if isinstance(value, list) else value[part]
        if isinstance(value, dict):
            value = value["model"] + " @ " + value["effort"]
        result[key] = str(value)
    return result


def changes(before, after):
    if before == after:
        return
    if isinstance(before, str) and isinstance(after, str):
        old, new = before.split(), after.split()
        operations = SequenceMatcher(None, old, new, autojunk=False).get_opcodes()
        for i, (op, a, b, c, d) in enumerate(operations):
            if op == "equal":
                continue
            # Anchor replacements to neighboring unchanged words so an approved edit
            # cannot move to another occurrence of the same word in the section.
            left = min(3, a - operations[i - 1][1]) if i and op == "replace" else 0
            right = min(3, operations[i + 1][2] - b) if i + 1 < len(operations) and op == "replace" else 0
            yield " ".join(old[a-left:b+right]), " ".join(new[c-left:d+right])
    elif isinstance(before, list) and isinstance(after, list):
        def key(item):
            return json.dumps(item, ensure_ascii=False, sort_keys=True)
        for op, a, b, c, d in SequenceMatcher(
            None, list(map(key, before)), list(map(key, after)), autojunk=False,
        ).get_opcodes():
            if op != "equal":
                yield before[a:b], after[c:d]
    else:
        yield before, after


def compare(baseline, dist, anchors_only):
    for lang in ("", "ko/"):
        for route in PAGES + REDIRECTS:
            route = lang + route
            old, new = [
                Document((directory / route / "index.html").read_text(encoding="utf-8")).root
                for directory in (baseline, dist)
            ]
            old_ids, new_ids = identify(old), identify(new)
            for name, locations in new_ids.items():
                if len(locations) != 1:
                    yield route, "duplicate id " + name, 1, len(locations)
            if route.removeprefix("ko/") in REDIRECTS:
                if not anchors_only:
                    a, b = redirect(old, route), redirect(new, route)
                    for name in sorted(a.keys() | b.keys()):
                        for before, after in changes(a.get(name), b.get(name)):
                            yield route, name, before, after
                continue
            for name, [(tag, section)] in old_ids.items():
                if tag == "symbol" or name == "sn-toc-title":
                    if name not in new_ids and not anchors_only:
                        yield route, "non-navigation id " + name, tag, None
                elif name not in new_ids or new_ids[name][0][1] != section:
                    yield route, "anchor " + name, [section], [new_ids[name][0][1]] if name in new_ids else None
            if anchors_only:
                continue
            old_text, new_text = old.text(), new.text()
            for key, value in sorted(facts_in(route, ROOT).items()):
                # Some copy leaves feed an interaction or ARIA attribute; check visible uses here.
                if value in old_text and value not in new_text:
                    yield route, "fact " + key, value, None
            a, b = records(old, route, baseline=True), records(new, route)
            for name in sorted(a.keys() | b.keys()):
                for before, after in changes(a.get(name), b.get(name)):
                    yield route, name, before, after


def entry_key(route, record, before, after):
    return json.dumps([route, record, before, after], ensure_ascii=False, sort_keys=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dist", nargs="?", type=Path)
    parser.add_argument("--anchors-only", action="store_true")
    parser.add_argument("--expected", type=Path, default=ROOT / "content/content-diff-expected.json")
    parser.add_argument("--build-baseline", type=Path, metavar="DIR")
    parser.add_argument("--revision", default=BASELINE)
    args = parser.parse_args()
    if args.build_baseline:
        if args.dist or args.anchors_only:
            parser.error("--build-baseline is a standalone command")
        print(build_baseline(args.build_baseline, args.revision))
        return 0
    if not args.dist or args.revision != BASELINE:
        parser.error("provide DIST for comparison against the frozen baseline")

    expected = {}
    if not args.anchors_only:
        entries = json.loads(args.expected.read_text())
        if not isinstance(entries, list):
            raise ValueError("expected differences must be a list")
        for entry in entries:
            route, record, before, after, reason = (entry[k] for k in ("route", "record", "before", "after", "reason"))
            key = entry_key(route, record, before, after)
            if (key in expected or not isinstance(reason, str) or not reason.strip() or before == after
                    or record.startswith(("anchor ", "duplicate id ", "fact "))):
                raise ValueError(f"invalid or duplicate expected difference at /{route} {record}")
            count = entry.get("count", 1)
            if type(count) is not int or count < 1:
                raise ValueError(f"invalid expected difference count at /{route} {record}")
            expected[key] = (reason, count)

    observed = Counter()
    failed = False
    label = "ANCHORS" if args.anchors_only else "CONTENT-DIFF"
    with tempfile.TemporaryDirectory(prefix="cc-baseline-diff-") as work:
        baseline = Path(work) / "dist"
        build_baseline(baseline)
        for route, record, before, after in compare(baseline, args.dist, args.anchors_only):
            key = entry_key(route, record, before, after)
            observed[key] += 1
            reason, count = expected.get(key, (None, 0))
            detail = f"/{route} {record} {before!r} -> {after!r}"
            if reason and observed[key] <= count:
                print(f"EXPLAINED {detail} ({reason})")
            else:
                print(f"UNEXPECTED {detail}")
                failed = True
    for key, (_, count) in sorted(expected.items()):
        if observed[key] < count:
            print(f"STALE {key} (expected {count}, observed {observed[key]})")
            failed = True
    if failed:
        print(f"{label}: FAIL")
        return 1
    print(f"{label}: PASS ({sum(observed.values())} explained)")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError, tarfile.TarError) as error:
        print(f"CONTENT-DIFF: FAIL ({error})")
        raise SystemExit(1) from None
