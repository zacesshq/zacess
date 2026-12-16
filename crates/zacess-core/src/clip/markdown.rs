//! Dollar maths belongs to Markdown files. Clipboard and plain text keep literal dollars.
use super::text::{clip_run, numbered_blocks, text_to_document};
use crate::maths::{parse, to_plain};
use crate::model::{BlockKind, Document, ListItem, Run, TextRole};

fn inline(text: &str, make: fn(&str) -> Run) -> Vec<Run> {
    let mut runs = Vec::new();
    let mut start = 0;
    let mut pos = 0;
    let mut ticks = 0;
    while pos < text.len() {
        let rest = &text[pos..];
        let c = rest.chars().next().unwrap();
        pos += c.len_utf8();
        if c == '\\' {
            pos += text[pos..].chars().next().map_or(0, char::len_utf8);
            continue;
        }
        if c == '`' {
            let count = rest.bytes().take_while(|&b| b == b'`').count();
            if ticks == 0 {
                ticks = count;
            } else if ticks == count {
                ticks = 0;
            }
            pos += count - 1;
            continue;
        }
        if ticks != 0 || c != '$' {
            continue;
        }
        let open = pos - 1;
        let double = rest.starts_with("$$");
        if double {
            pos += 1;
        }
        if !double && text[pos..].starts_with(char::is_whitespace) {
            continue;
        }
        let mut escaped = false;
        let end = text[pos..].char_indices().find_map(|(i, ch)| {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '$' {
                return Some(i + pos);
            }
            None
        });
        let Some(end) = end else { break };
        let close = end + if double { 2 } else { 1 };
        let body = &text[pos..end];
        if body.trim().is_empty()
            || body.contains('`')
            || (!double && reads_as_money(body))
            || (double && !text[end..].starts_with("$$"))
            || (!double
                && (body.ends_with(char::is_whitespace)
                    || text[close..]
                        .starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_' || c == '{')
                    || body
                        .chars()
                        .all(|c| c.is_ascii_digit() || matches!(c, '.' | ','))
                    || (body.chars().all(|c| c.is_ascii_uppercase() || c == '_')
                        && body.len() > 1)
                    || body.starts_with(['{', '('])
                        && body.ends_with(['}', ')'])
                        && !body.contains(['^', '+', '=', '\\'])))
        {
            continue;
        }
        if start < open {
            runs.push(make(&text[start..open]));
        }
        let latex = body.trim();
        let mut run = make(&to_plain(&parse(latex)));
        run.latex = Some(latex.into());
        runs.push(run);
        start = close;
        pos = close;
    }
    if start < text.len() || runs.is_empty() {
        runs.push(make(&text[start..]));
    }
    runs
}

/// "$5 a month and he paid 6$" opens and closes like an equation but holds an amount and words.
fn reads_as_money(body: &str) -> bool {
    body.starts_with(|c: char| c.is_ascii_digit())
        && !body.contains(['\\', '^', '_', '='])
        && body
            .split_whitespace()
            .skip(1)
            .any(|word| word.len() > 1 && word.chars().all(char::is_alphabetic))
}

/// Spells an equation so that [`translated_runs`] reads it back. Double signs carry the few that
/// look like a price or a shell variable between single ones, such as `5` and `RC`.
pub fn written(latex: &str, next: Option<char>) -> String {
    let single = format!("${latex}$");
    let sentence = format!("{single}{}", next.map(String::from).unwrap_or_default());
    if inline(&sentence, |s| Run::typed(s))
        .first()
        .is_some_and(|run| run.latex.as_deref() == Some(latex))
    {
        single
    } else {
        format!("$${latex}$$")
    }
}

pub(crate) fn translated_runs(text: &str, original: &[Run]) -> Vec<Run> {
    let mut runs = inline(text, |s| Run::typed(s));
    if runs.iter().any(|run| run.latex.is_some()) {
        return runs;
    }
    // older translations kept only the plain spelling of each inline equation
    let mut rest = text;
    let mut restored = Vec::new();
    for equation in original
        .iter()
        .filter(|r| r.latex.is_some() && !r.text.is_empty())
    {
        let Some((before, after)) = rest.split_once(&equation.text) else {
            continue;
        };
        if before.ends_with(char::is_alphanumeric) || after.starts_with(char::is_alphanumeric) {
            continue;
        }
        if !before.is_empty() {
            restored.push(Run::typed(before));
        }
        let mut run = Run::typed(&equation.text);
        run.latex = equation.latex.clone();
        restored.push(run);
        rest = after;
    }
    if !restored.is_empty() {
        if !rest.is_empty() {
            restored.push(Run::typed(rest));
        }
        runs = restored;
    }
    runs
}

fn words(runs: &mut Vec<Run>) {
    *runs = runs
        .iter()
        .flat_map(|run| inline(&run.text, |s| clip_run(s)))
        .collect();
}

fn items(list: &mut [ListItem]) {
    for item in list {
        words(&mut item.runs);
        items(&mut item.children);
    }
}

fn prose(lines: &mut Vec<&str>, blocks: &mut Vec<BlockKind>) {
    if let Some(doc) = text_to_document(&lines.join("\n")) {
        for block in doc.blocks {
            let mut kind = block.kind;
            match &mut kind {
                BlockKind::Heading { runs, .. } | BlockKind::Paragraph { runs, .. } => words(runs),
                BlockKind::List { items: list, .. } => items(list),
                _ => {}
            }
            blocks.push(kind);
        }
    }
    lines.clear();
}

fn is_item(line: &str) -> bool {
    let trim = line.trim_start();
    let after_number = trim.trim_start_matches(|c: char| c.is_ascii_digit());
    ["- ", "* ", "+ "].iter().any(|mark| trim.starts_with(mark))
        || (after_number.len() < trim.len()
            && (after_number.starts_with(". ") || after_number.starts_with(") ")))
}

fn is_indented(line: &str) -> bool {
    line.starts_with("    ") || line.starts_with('\t')
}

pub fn document(text: &str, name: &str) -> Option<Document> {
    if !name.rsplit_once('.').is_some_and(|(_, ext)| {
        ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")
    }) {
        return text_to_document(text);
    }
    let mut doc = text_to_document(text)?;
    let mut blocks = Vec::new();
    let mut plain = Vec::new();
    let mut lines = text.lines().peekable();
    let mut after_blank = true;
    let mut in_list = false;
    while let Some(line) = lines.next() {
        let trim = line.trim();
        let blank = trim.is_empty();
        let fenced = trim.starts_with("```") || trim.starts_with("~~~");
        // under a list item an indent means a nested item or more of the same one. Straight after
        // a paragraph it is a wrapped line
        let indented = is_indented(line) && !blank && after_blank && !in_list;
        if is_item(line) && !indented {
            in_list = true;
        } else if !blank && after_blank && !line.starts_with([' ', '\t']) {
            in_list = false;
        }
        after_blank = blank;
        if fenced || indented {
            prose(&mut plain, &mut blocks);
            let mut code = vec![line];
            if fenced {
                let mark = trim.as_bytes()[0];
                let fence = &trim[..trim.bytes().take_while(|&c| c == mark).count()];
                for next in lines.by_ref() {
                    code.push(next);
                    if next.trim().starts_with(fence) {
                        break;
                    }
                }
            } else {
                while let Some(next) =
                    lines.next_if(|next| is_indented(next) || next.trim().is_empty())
                {
                    code.push(next);
                }
                while code.last().is_some_and(|last| last.trim().is_empty()) {
                    code.pop();
                    after_blank = true;
                }
            }
            blocks.push(BlockKind::Paragraph {
                runs: vec![clip_run(code.join("\n"))],
                role: TextRole::Code,
            });
        } else if let Some(rest) = trim.strip_prefix("$$") {
            let mut display = vec![rest];
            if rest.is_empty() {
                for next in lines.by_ref() {
                    display.push(next);
                    if next.trim_end().ends_with("$$") {
                        break;
                    }
                }
            }
            let joined = display.join("\n");
            if let Some(source) = joined.trim().strip_suffix("$$")
                && !source.trim().is_empty()
                && !source.contains("$$")
            {
                prose(&mut plain, &mut blocks);
                let latex = source.trim().to_owned();
                blocks.push(BlockKind::Equation {
                    runs: vec![clip_run(to_plain(&parse(&latex)))],
                    latex: Some(latex),
                    mathml: None,
                    display: true,
                });
            } else {
                plain.push(line);
                plain.extend(display.into_iter().skip(1));
            }
        } else {
            plain.push(line);
        }
    }
    prose(&mut plain, &mut blocks);
    doc.blocks = numbered_blocks(blocks);
    Some(doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_markdown_maths_is_structured() {
        let input = include_str!("../../../../apps/web/src/test/fixtures/dollars.md");
        let doc = document(input, "page.md").unwrap();
        let maths: Vec<_> = doc.runs().filter_map(|r| r.latex.as_deref()).collect();
        assert_eq!(maths, ["x^2", "\\frac{1}{2}"]);
        assert_eq!(
            doc.blocks
                .iter()
                .filter(|b| matches!(b.kind, BlockKind::Equation { .. }))
                .count(),
            2
        );
        assert!(doc.plain_text().contains("costs $5 and $10"));
        assert!(
            document(input, "page.txt")
                .unwrap()
                .runs()
                .all(|r| r.latex.is_none())
        );
    }

    fn outline(text: &str) -> Vec<(bool, String)> {
        let code = |kind: &BlockKind| {
            matches!(
                kind,
                BlockKind::Paragraph {
                    role: TextRole::Code,
                    ..
                }
            )
        };
        let doc = document(text, "page.md").unwrap();
        doc.blocks
            .iter()
            .map(|b| (code(&b.kind), b.text()))
            .collect()
    }

    #[test]
    fn an_indent_is_code_only_where_markdown_says_so() {
        let same = |text: &str| {
            let plain = text_to_document(text).unwrap();
            let before: Vec<_> = plain.blocks.iter().map(|b| (false, b.text())).collect();
            assert_eq!(outline(text), before, "{text}");
        };
        same("- one\n    - two\n\t- three\n\n- four\n\n    more of four\n");
        same("1. one\n    - two\n");
        same("A long line\n    wrapped with an indent\n");
        let blocks = outline("Text\n\n    let a = 1;\n\n    let b = 2;\n\nEnd");
        assert_eq!(
            blocks,
            [
                (false, "Text".into()),
                (true, "    let a = 1;\n\n    let b = 2;".into()),
                (false, "End".into())
            ]
        );
        // a list ends at the next plain paragraph, so code can follow it
        assert!(outline("- one\n\nText\n\n    code").last().unwrap().0);
    }

    #[test]
    fn amounts_stay_words() {
        for text in [
            "I paid $5/month and he paid 6$.",
            "between $5 and $10. Maybe $20",
            "US$5 (or AU$7)",
        ] {
            let doc = document(text, "page.md").unwrap();
            assert!(doc.runs().all(|r| r.latex.is_none()), "{text}");
            assert_eq!(doc.blocks[0].text(), text);
        }
        let doc = document("$2x + 3y$ and $5 \\text{ apples}$", "page.md").unwrap();
        assert_eq!(doc.runs().filter(|r| r.latex.is_some()).count(), 2);
    }

    #[test]
    fn every_equation_survives_the_pairing_editor() {
        for latex in ["x^2", "RC", "5", "3.14", "(x)", "{a}", "V = IR", "\\$5"] {
            for next in [" and", "s", ", so", "5"] {
                let text = format!("a {}{next}", written(latex, next.chars().next()));
                let runs = translated_runs(&text, &[]);
                assert_eq!(
                    runs.iter()
                        .filter_map(|r| r.latex.as_deref())
                        .collect::<Vec<_>>(),
                    [latex],
                    "{text}"
                );
            }
        }
    }
}
