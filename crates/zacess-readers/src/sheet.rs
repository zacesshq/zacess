use super::{archive, escape};
use calamine::{Reader, open_workbook_auto_from_rs};
use std::io::Cursor;

const MAX_CELLS: usize = 250_000;

// only the header decides. A separator inside a quoted header belongs to the field, including after a
// doubled quote. A header with neither keeps the comma so a later row cannot split one column
fn separator(bytes: &[u8]) -> u8 {
    let mut quoted = false;
    let mut commas = 0;
    let mut semis = 0;
    for &byte in bytes {
        match byte {
            b'"' => quoted = !quoted,
            b',' if !quoted => commas += 1,
            b';' if !quoted => semis += 1,
            b'\r' | b'\n' if !quoted => break,
            _ => {}
        }
    }
    if semis > commas { b';' } else { b',' }
}

fn table(
    html: &mut String,
    name: &str,
    rows: impl Iterator<Item = Result<Vec<String>, String>>,
    left: &mut usize,
) -> Result<(), String> {
    html.push_str(&format!("<table><caption>{}</caption>", escape(name)));
    // the cell budget is spent as rows arrive, so a long file stops before it is held. The rows are then
    // kept so a header shorter than a later row can be widened: every cell needs a column name
    let mut all = Vec::new();
    for row in rows {
        let row = row?;
        *left = left.checked_sub(row.len()).ok_or("too many cells")?;
        all.push(row);
    }
    let width = all.iter().map(Vec::len).max().unwrap_or(0);
    for (index, mut row) in all.into_iter().enumerate() {
        if index == 0 {
            row.resize(width, String::new());
        }
        let tag = if index == 0 { "th" } else { "td" };
        html.push_str("<tr>");
        for (column, value) in row.iter().enumerate() {
            let text = if index == 0 && value.trim().is_empty() {
                (column + 1).to_string()
            } else {
                escape(value)
            };
            html.push_str(&format!("<{tag}>{text}</{tag}>"));
        }
        html.push_str("</tr>");
        if html.len() > 32 * 1024 * 1024 {
            return Err("table too large".into());
        }
    }
    html.push_str("</table>");
    Ok(())
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen::prelude::wasm_bindgen)]
pub fn read_sheet(bytes: &[u8], ext: &str, name: &str) -> Result<String, String> {
    let mut html = String::new();
    let mut left = MAX_CELLS;
    if matches!(ext, "csv" | "tsv") {
        let mut reader = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(ext == "csv")
            .delimiter(if ext == "tsv" {
                b'\t'
            } else {
                separator(bytes)
            })
            .from_reader(bytes);
        // rows stream straight into the table, so its cell budget stops a long file before it is held
        let rows = reader.records().map(|record| {
            record
                .map(|row| row.iter().map(str::to_owned).collect())
                .map_err(|e| e.to_string())
        });
        table(&mut html, name, rows, &mut left)?;
    } else {
        if ext != "xls" {
            archive(bytes)?;
        }
        let mut book = open_workbook_auto_from_rs(Cursor::new(bytes)).map_err(|e| e.to_string())?;
        let mut sheets = Vec::new();
        for name in book.sheet_names() {
            let range = book.worksheet_range(&name).map_err(|e| e.to_string())?;
            if range.is_empty() {
                continue;
            }
            table(
                &mut html,
                &name,
                range
                    .rows()
                    .map(|row| Ok(row.iter().map(ToString::to_string).collect())),
                &mut left,
            )?;
            sheets.push((name, range));
        }
        if ext != "xls" {
            charts(bytes, ext, &sheets, &mut html)?;
        }
    }
    Ok(html)
}

fn cell(s: &str) -> Option<(u32, u32)> {
    let s = s.trim_start_matches('.').replace('$', "");
    let i = s.find(|c: char| c.is_ascii_digit())?;
    let col = s[..i].bytes().try_fold(0u32, |acc, c| {
        if !c.is_ascii_alphabetic() {
            return None;
        }
        acc.checked_mul(26)?
            .checked_add((c.to_ascii_uppercase() - b'A' + 1) as u32)
    })?;
    Some((
        s[i..].parse::<u32>().ok()?.checked_sub(1)?,
        col.checked_sub(1)?,
    ))
}

fn range_values(
    sheets: &[(String, calamine::Range<calamine::Data>)],
    formula: &str,
) -> Option<Vec<String>> {
    let (start, end) = formula
        .trim()
        .split_once(':')
        .map_or((formula, None), |(a, b)| (a, Some(b)));
    let (name, first) = start.rsplit_once('!').or_else(|| start.rsplit_once('.'))?;
    let name = name
        .trim_start_matches('$')
        .trim_matches('\'')
        .replace("''", "'");
    let range = &sheets.iter().find(|(key, _)| key == &name)?.1;
    let (r, c) = cell(first)?;
    let (rr, cc) = if let Some(last) = end {
        cell(last.rsplit_once('.').map_or(last, |(_, v)| v))?
    } else {
        (r, c)
    };
    if r > rr || c > cc || (rr > r && cc > c) || rr - r >= 10000 || cc - c >= 10000 {
        return None;
    }
    let mut data = Vec::new();
    let mut budget = 4 * 1024 * 1024;
    for row in r..=rr {
        for col in c..=cc {
            let value = range
                .get_value((row, col))
                .map(ToString::to_string)
                .unwrap_or_default();
            budget = usize::checked_sub(budget, value.len())?;
            data.push(value);
        }
    }
    Some(data)
}

fn charts(
    bytes: &[u8],
    ext: &str,
    sheets: &[(String, calamine::Range<calamine::Data>)],
    out: &mut String,
) -> Result<(), String> {
    use super::xml::{Parts, attr, parse, relations};
    let mut lookup = |s: &str| range_values(sheets, s).unwrap_or_default();
    let mut parts = Parts {
        zip: archive(bytes)?,
        left: 128 * 1024 * 1024,
    };
    if ext == "ods" {
        let xml = parts.xml("content.xml")?;
        super::chart::open_document(&mut parts, &xml, &mut lookup, out)?;
    } else if ext == "xlsx" {
        let workbook = parts.xml("xl/workbook.xml")?;
        let paths = relations(&parts.xml("xl/_rels/workbook.xml.rels")?, "xl/workbook.xml")?;
        for node in parse(&workbook)?
            .descendants()
            .filter(|n| n.tag_name().name() == "sheet")
        {
            let Some(sheet) = attr(node, "id").and_then(|id| paths.get(id)) else {
                continue;
            };
            let Some((dir, name)) = sheet.rsplit_once('/') else {
                continue;
            };
            let rels = format!("{dir}/_rels/{name}.rels");
            if parts.zip.index_for_name(&rels).is_none() {
                continue;
            }
            let paths = relations(&parts.xml(&rels)?, sheet)?;
            let xml = parts.xml(sheet)?;
            for drawing in parse(&xml)?
                .descendants()
                .filter(|n| n.tag_name().name() == "drawing")
            {
                if let Some(path) = attr(drawing, "id").and_then(|id| paths.get(id)) {
                    let xml = parts.xml(path)?;
                    super::chart::linked(&mut parts, path, &xml, &mut lookup, out)?;
                }
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    #[test]
    fn workbook_sheets_share_the_cell_budget() {
        let rows = || (0..500).map(|_| Ok(vec!["a".to_string(); 250]));
        let mut html = String::new();
        let mut left = super::MAX_CELLS;
        // two sheets of 125,000 cells use the whole budget and a third cell more is refused
        super::table(&mut html, "One", rows(), &mut left).unwrap();
        super::table(&mut html, "Two", rows(), &mut left).unwrap();
        assert_eq!(left, 0);
        assert_eq!(
            super::table(
                &mut html,
                "Three",
                std::iter::once(Ok(vec!["a".into()])),
                &mut left
            ),
            Err("too many cells".into())
        );
    }

    #[test]
    fn a_table_stops_at_thirty_two_mebibytes() {
        let read = |length: usize| {
            let mut html = String::new();
            let mut left = super::MAX_CELLS;
            let row = Ok(vec!["x".repeat(length)]);
            super::table(&mut html, "T", std::iter::once(row), &mut left).map(|_| html)
        };
        // the caption and the markup round the one cell share the 32 MiB with its text
        let fits = 32 * 1024 * 1024 - "<table><caption>T</caption><tr><th></th></tr>".len();
        assert_eq!(
            read(fits).unwrap().len(),
            32 * 1024 * 1024 + "</table>".len()
        );
        assert_eq!(read(fits + 1), Err("table too large".into()));
    }

    #[test]
    fn uneven_rows_and_semicolons_keep_their_cells() {
        let html =
            super::read_sheet(b"Name;Mark\n\"A,B\";9\nB\nC;10;other", "csv", "marks").unwrap();
        assert!(html.contains("<th>Name</th><th>Mark</th>"));
        assert!(html.contains("<td>A,B</td><td>9</td>"));
        assert!(html.contains("<td>B</td></tr>"));
        assert!(html.contains("<td>10</td><td>other</td>"));
        let comma = super::read_sheet(b"\"Name;group\",Age\nA,20", "csv", "names").unwrap();
        assert!(comma.contains("<th>Name;group</th><th>Age</th>"));
    }

    #[test]
    fn a_one_column_header_keeps_later_semicolons_and_names_every_column() {
        let html = super::read_sheet(b"Comment\nGood; clear\nOK", "csv", "Notes").unwrap();
        assert!(html.contains("<td>Good; clear</td>"), "{html}");
        let html = super::read_sheet(b"Name\nAda,42", "csv", "People").unwrap();
        assert!(html.contains("<th>Name</th><th>2</th>"), "{html}");
    }

    #[test]
    fn quoted_fields_are_text() {
        let html = super::read_sheet(b"Name,Mark\n\"A, B\",<a>", "csv", "A & B").unwrap();
        assert!(html.contains("<caption>A &amp; B</caption>"));
        assert!(html.contains("<th>Mark</th>"));
        assert!(html.contains("<td>A, B</td><td>&lt;a&gt;</td>"));
    }
}
