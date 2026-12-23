use super::{
    escape,
    xml::{Parts, attr, parse, relations, resolve},
};
use roxmltree::Node;
use std::collections::HashSet;

const LIMIT: usize = 10000;
pub(crate) type Lookup<'a> = dyn FnMut(&str) -> Vec<String> + 'a;

fn child<'a, 'b>(n: Node<'a, 'b>, name: &str) -> Option<Node<'a, 'b>> {
    n.children().find(|v| v.tag_name().name() == name)
}

fn title(node: Node<'_, '_>) -> String {
    let name = node
        .descendants()
        .find(|n| n.tag_name().name() == "title")
        .map(|n| {
            n.descendants()
                .filter(|t| matches!(t.tag_name().name(), "t" | "v" | "p"))
                .filter_map(|t| t.text())
                .collect::<String>()
        })
        .unwrap_or_default();
    if name.trim().is_empty() {
        crate::word("Chart")
    } else {
        name
    }
}

fn push(out: &mut String, value: &str) -> Result<(), String> {
    if out.len() + value.len() > 16 * 1024 * 1024 {
        return Err("chart too large".into());
    }
    out.push_str(value);
    Ok(())
}

fn table(
    out: &mut String,
    title: &str,
    rows: &[Vec<String>],
    labelled: bool,
) -> Result<(), String> {
    if rows.len() < 2 || rows[0].is_empty() {
        return Ok(());
    }
    push(out, &format!("<table><caption>{}</caption>", escape(title)))?;
    for (i, row) in rows.iter().enumerate() {
        push(out, "<tr>")?;
        for (j, value) in row.iter().enumerate() {
            // a category identifies its value when a screen reader moves across a row
            let row_header = labelled && j == 0 && row.len() > 1 && !value.trim().is_empty();
            let tag = if i == 0 || row_header { "th" } else { "td" };
            let text = if i == 0 && value.trim().is_empty() {
                if j == 0 {
                    crate::word("Category")
                } else {
                    crate::word("Series {number}").replace("{number}", &j.to_string())
                }
            } else {
                value.clone()
            };
            push(out, &format!("<{tag}>{}</{tag}>", escape(&text)))?;
        }
        push(out, "</tr>")?;
    }
    push(out, "</table>")
}

fn points(n: Option<Node<'_, '_>>, lookup: &mut Lookup<'_>) -> Result<Vec<String>, String> {
    let Some(n) = n else { return Ok(vec![]) };
    let mut values = Vec::new();
    for pt in n.descendants().filter(|v| v.tag_name().name() == "pt") {
        let idx = pt
            .attribute("idx")
            .and_then(|v| v.parse::<usize>().ok())
            .unwrap_or(values.len());
        if idx >= LIMIT {
            return Err("chart index too large".into());
        }
        if idx >= values.len() {
            values.resize(idx + 1, String::new())
        }
        values[idx] = child(pt, "v")
            .and_then(|v| v.text())
            .unwrap_or_default()
            .into();
    }
    // formula-only charts can refer to cells in this workbook, never an external resource
    if values.is_empty() {
        if let Some(formula) = n
            .descendants()
            .find(|v| v.tag_name().name() == "f")
            .and_then(|v| v.text())
        {
            values = lookup(formula)
        } else if let Some(s) = child(n, "v").and_then(|v| v.text()) {
            values.push(s.into());
        }
    }
    Ok(values)
}

fn office(xml: &str, lookup: &mut Lookup<'_>, out: &mut String) -> Result<(), String> {
    let doc = parse(xml)?;
    let caption = title(doc.root());
    for (i, series) in doc
        .descendants()
        .filter(|n| n.tag_name().name() == "ser")
        .enumerate()
    {
        let values = points(
            child(series, "val").or_else(|| child(series, "yVal")),
            lookup,
        )?;
        if values.is_empty() {
            continue;
        }
        let categories = points(
            child(series, "cat").or_else(|| child(series, "xVal")),
            lookup,
        )?;
        let label = points(child(series, "tx"), lookup)?
            .into_iter()
            .next()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| {
                crate::word("Series {number}").replace("{number}", &(i + 1).to_string())
            });
        let heading = if child(series, "xVal").is_some() {
            "X"
        } else if categories.is_empty() {
            "Point"
        } else {
            "Category"
        };
        let mut rows = vec![vec![crate::word(heading), label]];
        for (i, value) in values.into_iter().enumerate() {
            let key = if categories.is_empty() {
                (i + 1).to_string()
            } else {
                categories.get(i).cloned().unwrap_or_default()
            };
            rows.push(vec![key, value]);
        }
        table(out, &caption, &rows, heading == "Category")?;
    }
    Ok(())
}

pub(crate) fn linked(
    parts: &mut Parts<'_>,
    base: &str,
    xml: &str,
    lookup: &mut Lookup<'_>,
    out: &mut String,
) -> Result<(), String> {
    let (dir, name) = base.rsplit_once('/').ok_or("invalid chart parent")?;
    let links = format!("{dir}/_rels/{name}.rels");
    if parts.zip.index_for_name(&links).is_none() {
        return Ok(());
    }
    let targets = relations(&parts.xml(&links)?, base)?;
    let mut seen = HashSet::new();
    for n in parse(xml)?
        .descendants()
        .filter(|n| n.tag_name().name() == "chart")
    {
        if let Some(path) = attr(n, "id").and_then(|id| targets.get(id))
            && seen.insert(path)
        {
            let chart = parts.xml(path)?;
            office(&chart, lookup, out)?;
        }
    }
    Ok(())
}

fn repeats(node: Node<'_, '_>, key: &str) -> Result<usize, String> {
    attr(node, key)
        .unwrap_or("1")
        .parse()
        .ok()
        .filter(|&n| n > 0 && n <= LIMIT)
        .ok_or("invalid chart repetition".into())
}

fn od_chart(node: Node<'_, '_>, lookup: &mut Lookup<'_>, out: &mut String) -> Result<(), String> {
    // office:chart wraps the chart:chart that owns the plot and its data
    if child(node, "chart").is_some() {
        return Ok(());
    }
    let caption = title(node);
    if let Some(data) = child(node, "table") {
        let mut rows = Vec::new();
        let mut budget = 16 * 1024 * 1024usize;
        for row in data
            .descendants()
            .filter(|n| n.tag_name().name() == "table-row")
        {
            let mut cells = Vec::new();
            let copies = repeats(row, "number-rows-repeated")?;
            for cell in row
                .children()
                .filter(|n| matches!(n.tag_name().name(), "table-cell" | "covered-table-cell"))
            {
                let mut value = cell
                    .descendants()
                    .filter(|n| n.is_text())
                    .filter_map(|n| n.text())
                    .collect::<String>();
                if value.trim().is_empty() {
                    value = attr(cell, "value")
                        .or_else(|| attr(cell, "string-value"))
                        .unwrap_or_default()
                        .into()
                }
                let count = repeats(cell, "number-columns-repeated")?;
                budget = budget
                    .checked_sub(
                        (value.len() + 32)
                            .saturating_mul(count)
                            .saturating_mul(copies),
                    )
                    .ok_or("chart too large")?;
                cells.extend(std::iter::repeat_n(value, count));
            }
            if !cells.is_empty() {
                rows.extend(std::iter::repeat_n(cells, copies))
            }
        }
        if rows.len() > 1 {
            // the local table starts at A1 with one header row
            let labelled = node.descendants().any(|n| {
                n.tag_name().name() == "categories"
                    && attr(n, "cell-range-address")
                        .and_then(|s| s.split(':').next())
                        .and_then(|s| s.rsplit('.').next())
                        .is_some_and(|cell| cell.replace('$', "") == "A2")
            });
            return table(out, &caption, &rows, labelled);
        }
    }
    let cats = node
        .descendants()
        .find(|n| n.tag_name().name() == "categories")
        .and_then(|n| attr(n, "cell-range-address"))
        .map(&mut *lookup)
        .unwrap_or_default();
    for (i, ser) in node
        .descendants()
        .filter(|n| n.tag_name().name() == "series")
        .enumerate()
    {
        if let Some(address) = attr(ser, "values-cell-range-address") {
            let values = lookup(address);
            let label = attr(ser, "label-cell-address")
                .and_then(|s| lookup(s).into_iter().next())
                .unwrap_or_else(|| {
                    crate::word("Series {number}").replace("{number}", &(i + 1).to_string())
                });
            let mut rows = vec![vec![crate::word("Category"), label]];
            for (j, value) in values.into_iter().enumerate() {
                rows.push(vec![
                    cats.get(j).cloned().unwrap_or_else(|| (j + 1).to_string()),
                    value,
                ]);
            }
            table(out, &caption, &rows, !cats.is_empty())?;
        }
    }
    Ok(())
}

pub(crate) fn open_document(
    parts: &mut Parts<'_>,
    xml: &str,
    lookup: &mut Lookup<'_>,
    out: &mut String,
) -> Result<(), String> {
    let mut seen = HashSet::new();
    for node in parse(xml)?.descendants() {
        match node.tag_name().name() {
            "chart" => od_chart(node, lookup, out)?,
            "object" => {
                if let Some(path) = attr(node, "href").and_then(|v| resolve("content.xml", v)) {
                    let path = format!("{path}/content.xml");
                    if seen.insert(path.clone()) && parts.zip.index_for_name(&path).is_some() {
                        let data = parts.xml(&path)?;
                        for chart in parse(&data)?
                            .descendants()
                            .filter(|n| n.tag_name().name() == "chart")
                        {
                            od_chart(chart, lookup, out)?;
                        }
                    }
                }
            }
            _ => (),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chart_points_and_repeats_stop_at_the_limit() {
        let chart = |idx: usize| {
            format!("<chart><ser><val><pt idx='{idx}'><v>1</v></pt></val></ser></chart>")
        };
        let mut html = String::new();
        office(&chart(LIMIT - 1), &mut |_| vec![], &mut html).unwrap();
        assert_eq!(
            office(&chart(LIMIT), &mut |_| vec![], &mut html),
            Err("chart index too large".into())
        );
        let open = |rows: usize| {
            format!(
                "<chart><table><table-row number-rows-repeated='{rows}'><table-cell>1</table-cell></table-row></table></chart>"
            )
        };
        for (rows, fits) in [(LIMIT, true), (LIMIT + 1, false), (0, false)] {
            let xml = open(rows);
            let doc = parse(&xml).unwrap();
            let read = od_chart(doc.root_element(), &mut |_| vec![], &mut String::new());
            assert_eq!(read.is_ok(), fits, "{rows}");
            if !fits {
                assert_eq!(read, Err("invalid chart repetition".into()));
            }
        }
        // each cell costs its text plus 32 bytes, so 10,000 rows of 50 cells fit in 16 MiB and 51 do not
        let wide = |columns: usize| {
            format!(
                "<chart><table><table-row number-rows-repeated='{LIMIT}'><table-cell number-columns-repeated='{columns}'>1</table-cell></table-row></table></chart>"
            )
        };
        for (columns, fits) in [(50, true), (51, false)] {
            let xml = wide(columns);
            let doc = parse(&xml).unwrap();
            let read = od_chart(doc.root_element(), &mut |_| vec![], &mut String::new());
            if fits {
                read.unwrap();
            } else {
                assert_eq!(read, Err("chart too large".into()));
            }
        }
    }
    #[test]
    fn chart_output_stops_at_sixteen_mebibytes() {
        let mut out = String::new();
        push(&mut out, &"x".repeat(16 * 1024 * 1024)).unwrap();
        assert_eq!(push(&mut out, "x"), Err("chart too large".into()));
    }
    #[test]
    fn sparse_points_keep_labels_and_markup_is_inert() {
        let mut html = String::new();
        office(r#"<chart><ser><cat><pt idx="1"><v>&lt;b&gt;</v></pt></cat><val><pt idx="1"><v>3</v></pt></val></ser></chart>"#,&mut |_|vec![],&mut html).unwrap();
        assert!(html.contains("<td></td><td></td></tr><tr><th>&lt;b&gt;</th><td>3</td>"));
        assert!(
            office(
                r#"<chart><ser><val><pt idx="999999999"/></val></ser></chart>"#,
                &mut |_| vec![],
                &mut html
            )
            .is_err()
        );
    }
    #[test]
    fn scatter_keeps_xy_and_numeric_values() {
        let mut html = String::new();
        office("<chart><ser><xVal><pt idx='0'><v>2</v></pt></xVal><yVal><pt idx='0'><v>7.5</v></pt></yVal></ser></chart>",&mut |_|vec![],&mut html).unwrap();
        assert!(html.contains("<th>X</th>"));
        assert!(html.contains("<td>2</td><td>7.5</td>"));
    }
}
