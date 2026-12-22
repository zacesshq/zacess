//! What a test does when a tool it needs is not installed.
//!
//! Tests that drive Tesseract, pdftoppm, liblouis, EPUBCheck or whisper.cpp cannot run without
//! them. Locally they are skipped with a line on stderr that says which tool is missing. CI sets
//! `ZACESS_REQUIRE_TOOLS=1`, which turns that skip into a failure, so a tool that fails to install
//! can never let those tests pass without running.
//!
//! `1` requires the tools a package manager installs: Tesseract, pdftoppm and liblouis.
//! EPUBCheck and whisper.cpp need a download and a model, so they are required only when named,
//! as in `ZACESS_REQUIRE_TOOLS=1,epubcheck`. `all` requires every tool. Any other value is a
//! failure of its own, so a typo can never switch the check off without a sign.

use std::io::Write;

/// The variable that turns a missing tool into a failure.
pub(crate) const REQUIRE_TOOLS: &str = "ZACESS_REQUIRE_TOOLS";

/// Tools `ZACESS_REQUIRE_TOOLS=1` requires.
const INSTALLED_BY_CI: &[&str] = &["tesseract", "pdftoppm", "liblouis"];

/// Every tool a test may report as missing.
const KNOWN_TOOLS: &[&str] = &["tesseract", "pdftoppm", "liblouis", "epubcheck", "whisper"];

/// Whether a value of `ZACESS_REQUIRE_TOOLS` requires a tool. Panics on a name it does not know.
fn requires(setting: &str, tool: &str) -> bool {
    let names: Vec<&str> = setting.split(',').map(str::trim).collect();
    for named in &names {
        assert!(
            ["", "0", "1", "all"].contains(named) || KNOWN_TOOLS.contains(named),
            "{REQUIRE_TOOLS}={setting} names {named:?}: use 1, all or any of {}",
            KNOWN_TOOLS.join(", ")
        );
    }
    names.iter().any(|&named| {
        named == tool || named == "all" || (named == "1" && INSTALLED_BY_CI.contains(&tool))
    })
}

/// The failure a missing tool is under a setting or `None` when it is only skipped.
fn failure(setting: &str, tool: &str, why: &str) -> Option<String> {
    requires(setting, tool).then(|| format!("{why}: {REQUIRE_TOOLS}={setting} requires {tool}"))
}

/// What a missing tool is under a given setting: a panic when the setting requires it,
/// otherwise the skip line for the running test.
fn missing_under(setting: &str, tool: &str, why: &str) -> String {
    // a name outside the list would never be required, so its test would skip quietly in CI
    assert!(
        KNOWN_TOOLS.contains(&tool),
        "unknown tool {tool:?}: use one of {}",
        KNOWN_TOOLS.join(", ")
    );
    if let Some(message) = failure(setting, tool, why) {
        panic!("{message}");
    }
    format!(
        "skipped {}: {why}",
        std::thread::current().name().unwrap_or("a test")
    )
}

/// Reports a missing tool: a failure when `ZACESS_REQUIRE_TOOLS` requires it, otherwise a skip.
/// Call it and return from the test straight after.
pub(crate) fn missing(tool: &str, why: &str) {
    let skip = missing_under(&std::env::var(REQUIRE_TOOLS).unwrap_or_default(), tool, why);
    // written past the test harness's capture, so the skip shows in a normal `cargo test` run:
    // eprintln! would be captured and hidden for a test that passes
    let _ = writeln!(std::io::stderr(), "{skip}");
}

#[cfg(test)]
mod tests {
    use super::{missing_under, requires};
    use std::path::Path;

    #[test]
    fn one_requires_the_packaged_tools_and_names_add_the_rest() {
        for tool in ["tesseract", "pdftoppm", "liblouis"] {
            assert!(requires("1", tool));
            assert!(!requires("", tool));
            assert!(!requires("0", tool));
        }
        assert!(!requires("1", "epubcheck"));
        assert!(!requires("1", "whisper"));
        assert!(requires("1, epubcheck", "epubcheck"));
        assert!(requires("all", "whisper"));
        assert!(!requires("epubcheck", "tesseract"));
    }

    #[test]
    #[should_panic(expected = "names \"pdftopm\"")]
    fn a_misspelt_tool_name_is_a_failure() {
        requires("1,pdftopm", "liblouis");
    }

    #[test]
    #[should_panic(expected = "names \"true\"")]
    fn a_value_that_is_not_a_setting_is_a_failure() {
        requires("true", "liblouis");
    }

    #[test]
    fn a_required_tool_that_is_missing_is_a_failure_with_the_reason() {
        assert_eq!(
            super::failure("1", "liblouis", "lou_translate is not installed"),
            Some("lou_translate is not installed: ZACESS_REQUIRE_TOOLS=1 requires liblouis".into())
        );
        assert_eq!(super::failure("", "liblouis", "gone"), None);
    }

    #[test]
    #[should_panic(expected = "ZACESS_REQUIRE_TOOLS=1 requires liblouis")]
    fn a_required_tool_that_is_missing_panics() {
        missing_under("1", "liblouis", "lou_translate is not installed");
    }

    #[test]
    #[should_panic(expected = "unknown tool \"lou_translate\"")]
    fn a_tool_name_outside_the_list_is_a_failure() {
        // not required by any setting, so without the check it would only skip
        missing_under("", "lou_translate", "lou_translate is not installed");
    }

    /// Set on the copy of the test binary the skip line test starts.
    const PROBE: &str = "ZACESS_SKIP_LINE_PROBE";

    #[test]
    fn the_skip_line_shows_without_nocapture() {
        if std::env::var_os(PROBE).is_some() {
            // the copy started below: report a skip the way a real test does
            super::missing("epubcheck", "skip line probe");
            return;
        }
        let name = "test_tools::tests::the_skip_line_shows_without_nocapture";
        let out = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name])
            .env(PROBE, "1")
            .env_remove(super::REQUIRE_TOOLS)
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(out.status.success(), "the probe failed: {stderr}");
        assert!(
            stderr.contains(&format!("skipped {name}: skip line probe")),
            "no skip line on stderr: {stderr:?}"
        );
    }

    #[test]
    fn a_tool_that_is_not_required_is_only_skipped() {
        let name = "test_tools::tests::a_tool_that_is_not_required_is_only_skipped";
        assert_eq!(
            missing_under("", "liblouis", "lou_translate is not installed"),
            format!("skipped {name}: lou_translate is not installed")
        );
        assert_eq!(
            missing_under("1", "epubcheck", "EPUBCheck is not installed"),
            format!("skipped {name}: EPUBCheck is not installed")
        );
    }

    #[test]
    fn missing_reads_the_variable_ci_sets() {
        // CI has every tool installed, so no real test reaches missing() there: this one calls
        // it directly to prove the setting is read
        let setting = std::env::var(super::REQUIRE_TOOLS).unwrap_or_default();
        let tool = super::KNOWN_TOOLS
            .iter()
            .copied()
            .find(|&tool| requires(&setting, tool));
        // with nothing required the call would only print a skip line that is not real
        let Some(tool) = tool else { return };
        let outcome = std::panic::catch_unwind(|| super::missing(tool, "called on purpose"));
        assert!(
            outcome.is_err(),
            "{setting:?} requires {tool} but missing() let it pass"
        );
    }

    #[test]
    fn the_variable_is_the_one_ci_sets() {
        // ci.yml and the module docs name it, so a rename here has to be a rename there too
        assert_eq!(super::REQUIRE_TOOLS, "ZACESS_REQUIRE_TOOLS");
    }

    /// Source files under a folder, recursively.
    fn sources(dir: &Path, found: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, found);
            } else if path.extension().is_some_and(|e| e == "rs") {
                found.push(path);
            }
        }
    }

    /// Whether a source file prints something that reads like a skip for a missing tool.
    fn prints_a_skip(text: &str) -> bool {
        // print! and println! cover eprint! and eprintln! too: the arguments run to the `;`,
        // so a call rustfmt has split over several lines is still read whole
        ["print!(", "println!("].iter().any(|open| {
            text.match_indices(open).any(|(at, _)| {
                let call = text[at..].split(';').next().unwrap_or("").to_lowercase();
                call.contains("skip") || call.contains("not installed")
            })
        })
    }

    /// The tool each `test_tools::missing` call in a source file names.
    fn tools_named(text: &str) -> Vec<String> {
        text.split("test_tools::missing(")
            .skip(1)
            .map(|rest| {
                let rest = rest.trim_start().strip_prefix('"').unwrap_or("");
                rest.split('"').next().unwrap_or("").to_string()
            })
            .collect()
    }

    #[test]
    fn every_skip_for_a_missing_tool_goes_through_missing() {
        // a plain print and return would pass under ZACESS_REQUIRE_TOOLS=1 without running.
        // this is a reminder, not a proof: a bare return with no print at all is not seen
        let crates = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut files = Vec::new();
        sources(&crates, &mut files);
        let mut stray = Vec::new();
        let mut unknown = Vec::new();
        let mut calls = 0;
        for file in &files {
            let text = std::fs::read_to_string(file).unwrap();
            // examples tell a person at a terminal what is missing: they are not tests
            let example = file.components().any(|c| c.as_os_str() == "examples");
            // this file quotes the patterns it looks for, so it is left out
            if file.ends_with("test_tools.rs") {
                continue;
            }
            if !example && prints_a_skip(&text) {
                stray.push(file.display().to_string());
            }
            for tool in tools_named(&text) {
                calls += 1;
                if !super::KNOWN_TOOLS.contains(&tool.as_str()) {
                    unknown.push(format!("{} names {tool:?}", file.display()));
                }
            }
        }
        assert!(files.len() > 10, "found only {} source files", files.len());
        assert!(calls >= 10, "found only {calls} calls to missing()");
        assert!(stray.is_empty(), "skips that bypass missing(): {stray:?}");
        assert!(
            unknown.is_empty(),
            "missing() with an unknown tool: {unknown:?}"
        );
    }

    #[test]
    fn the_skip_scan_reads_a_skip_worded_any_way() {
        assert!(prints_a_skip("eprintln!(\"Skipped: liblouis is gone\");"));
        assert!(prints_a_skip(
            "eprintln!(\n    \"liblouis is not installed, so this did nothing\"\n);"
        ));
        assert!(prints_a_skip("println!(\"skipping\");"));
        assert!(!prints_a_skip("eprintln!(\"wrote {n} pages\"); // skip"));
        assert_eq!(
            tools_named("test_tools::missing(\n    \"whisper\",\n    \"gone\",\n);"),
            ["whisper"]
        );
    }
}
