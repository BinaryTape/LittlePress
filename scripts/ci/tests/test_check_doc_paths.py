"""Regression cases for the documentation check and its CI entry point."""

from pathlib import Path, PurePosixPath
import runpy
import subprocess

import yaml


ROOT = Path(__file__).resolve().parents[3]
checker = runpy.run_path(str(ROOT / "scripts/ci/check-doc-paths.py"))
find_missing = checker["find_missing"]


def test_requires_tracked_repository_targets(tmp_path: Path) -> None:
    files = {
        "README.md": (
            "[guide](docs/guide.mdx#usage)\n"
            "![figure](<docs/figure (small).png>)\n"
            "<img src=\"docs/figure%20(small).png\" />\n"
            "`scripts/run.sh`\n"
            "`./scripts/run.sh --local`\n"
        ),
        "docs/guide.mdx": (
            "[source][source]\n"
            "[source]: ../scripts/run.sh#L1\n"
            "[moved code](\n"
            "  ../scripts/old.sh\n"
            ")\n"
            "`../scripts/old.sh:12`\n"
            "[wrong case](../scripts/Run.sh)\n"
            "[untracked output](../scripts/untracked.sh)\n"
            '<img src="figure%20(small).png" srcset="figure%20(small).png 1x, missing@2x.png 2x" />\n'
            "`./littlepress install`; `../label`; `build/artifact.json`\n"
            "[local section](#usage) [website](/docs/usage) [external](https://example.com/missing.md)\n"
            "```md\n[example only](../scripts/not-real.sh)\n```\n"
        ),
        "docs/reference/old.md": "[retired](../../deleted.md)\n",
        "docs/figure (small).png": "",
        "scripts/run.sh": "",
    }
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    for name, content in files.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=tmp_path, check=True)
    (tmp_path / "scripts/untracked.sh").touch()

    guide = PurePosixPath("docs/guide.mdx")
    assert find_missing(tmp_path) == [
        (guide, 3, "../scripts/old.sh"),
        (guide, 6, "../scripts/old.sh:12"),
        (guide, 7, "../scripts/Run.sh"),
        (guide, 8, "../scripts/untracked.sh"),
        (guide, 9, "missing@2x.png"),
    ]


def test_docs_only_change_still_runs_core_path_check() -> None:
    filters = yaml.safe_load((ROOT / ".github/ci-paths.yml").read_text(encoding="utf-8"))
    workflow = yaml.safe_load((ROOT / ".github/workflows/checks.yml").read_text(encoding="utf-8"))
    assert {"**/*.md", "**/*.mdx"} <= set(filters["scripts"])
    assert "steps.filter.outputs.scripts" in workflow["jobs"]["changes"]["outputs"]["scripts"]
    assert "needs.changes.outputs.scripts == 'true'" in workflow["jobs"]["core"]["if"]
    assert "needs.changes.outputs.scripts" not in workflow["jobs"]["android"]["if"]
    assert "needs.changes.outputs.scripts" not in workflow["jobs"]["apple"]["if"]
    assert '"$PYTHON_BIN" "$SCRIPT_DIR/ci/check-doc-paths.py"' in (
        ROOT / "scripts/ci/core.sh"
    ).read_text(encoding="utf-8")


def test_code_spans_do_not_hide_links_following_them() -> None:
    markdown = (
        "`` An example containing `one` backtick ``\n"
        "[broken](docs/missing.md)\n"
        "`scripts/missing.py`\n"
        "[![badge](missing-img.png)](docs/guide.md)\n"
    )
    assert list(checker["references"](markdown)) == [
        (1, "An example containing `one` backtick", False),
        (2, "docs/missing.md", True),
        (3, "scripts/missing.py", False),
        (4, "docs/guide.md", True),
        (4, "missing-img.png", True),
    ]


def test_angle_brackets_preserve_website_routes_and_local_anchors() -> None:
    assert checker["link_path"]("</docs/usage>") == ""
    assert checker["link_path"]("<#usage>") == ""
    assert checker["link_path"]("<docs/user guide.md#usage>") == "docs/user guide.md"
