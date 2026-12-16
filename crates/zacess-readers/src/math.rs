//! Office equations as MathML, which the core reads the same way as an equation on a web page.

use super::{escape, xml::attr};
use roxmltree::Node;

/// Equations nest far less than this. Anything deeper keeps its text without its structure, so a
/// crafted file cannot use up the stack.
const MAX_DEPTH: usize = 32;
/// Names that Word users also type as plain letters, where they still mean the function.
const FUNCTIONS: &[&str] = &[
    "sin", "cos", "tan", "log", "ln", "exp", "max", "min", "lim", "det", "sinh", "cosh", "tanh",
];

fn name<'a>(node: Node<'a, '_>) -> &'a str {
    node.tag_name().name()
}

/// Whether a part of a document is an equation or a paragraph of them.
pub(crate) fn is_equation(node: Node<'_, '_>) -> bool {
    matches!(name(node), "oMath" | "oMathPara")
}

/// The equations in a part as `math` elements. Nothing when they hold no text.
pub(crate) fn equations(node: Node<'_, '_>) -> String {
    let own_line = name(node) == "oMathPara";
    node.descendants()
        .filter(|n| name(*n) == "oMath")
        .filter(|n| {
            n.descendants()
                .any(|t| t.is_text() && t.text().is_some_and(|t| !t.trim().is_empty()))
        })
        .map(|n| {
            let display = if own_line { " display=\"block\"" } else { "" };
            format!("<math{display}>{}</math>", inside(n, 0))
        })
        .collect()
}

/// A setting such as the character of an accent, from the properties of a part.
fn setting<'a>(node: Node<'a, '_>, key: &str) -> Option<&'a str> {
    let properties = node
        .children()
        .find(|n| name(*n).strip_suffix("Pr") == Some(name(node)))?;
    let found = properties.children().find(|n| name(*n) == key)?;
    Some(attr(found, "val").unwrap_or_default())
}

/// Whether a switch in the properties is on. Writing it without a value turns it on.
fn is_on(node: Node<'_, '_>, key: &str) -> bool {
    setting(node, key).is_some_and(|v| !matches!(v, "0" | "off" | "false"))
}

/// Everything in an element, side by side. Properties describe a part and hold no content.
fn inside(node: Node<'_, '_>, depth: usize) -> String {
    node.children()
        .filter(|n| n.is_element() && !name(*n).ends_with("Pr"))
        .map(|n| part(n, depth + 1))
        .collect()
}

fn group(inner: &str) -> String {
    format!("<mrow>{inner}</mrow>")
}

fn mark(text: &str) -> String {
    format!("<mo>{}</mo>", escape(text))
}

fn part(node: Node<'_, '_>, depth: usize) -> String {
    if depth > MAX_DEPTH {
        let text: String = node.descendants().filter_map(|n| n.text()).collect();
        return tokens(&text, false);
    }
    let all = |key: &str| -> Vec<String> {
        node.children()
            .filter(|n| name(*n) == key)
            .map(|n| group(&inside(n, depth)))
            .collect()
    };
    // a missing part is an empty one, so the parts after it keep their places
    let one = |key: &str| all(key).into_iter().next().unwrap_or_else(|| group(""));
    let drawn = |key: &str, default: &str| setting(node, key).unwrap_or(default).to_string();
    match name(node) {
        "r" => run(node),
        "f" => {
            let line = if setting(node, "type") == Some("noBar") {
                " linethickness=\"0\""
            } else {
                ""
            };
            format!("<mfrac{line}>{}{}</mfrac>", one("num"), one("den"))
        }
        "sSub" => format!("<msub>{}{}</msub>", one("e"), one("sub")),
        "sSup" => format!("<msup>{}{}</msup>", one("e"), one("sup")),
        "sSubSup" => format!(
            "<msubsup>{}{}{}</msubsup>",
            one("e"),
            one("sub"),
            one("sup")
        ),
        "sPre" => format!(
            "<mmultiscripts>{}<mprescripts/>{}{}</mmultiscripts>",
            one("e"),
            one("sub"),
            one("sup")
        ),
        "rad" => {
            let degree = node.children().find(|n| name(*n) == "deg");
            let shown = degree.is_some_and(|d| !inside(d, depth).is_empty());
            if shown && !is_on(node, "degHide") {
                format!("<mroot>{}{}</mroot>", one("e"), one("deg"))
            } else {
                format!("<msqrt>{}</msqrt>", one("e"))
            }
        }
        "nary" => {
            let sign = mark(&drawn("chr", "\u{222b}"));
            let bounds = (!is_on(node, "subHide"), !is_on(node, "supHide"));
            let sign = match bounds {
                (true, true) => {
                    format!(
                        "<munderover>{sign}{}{}</munderover>",
                        one("sub"),
                        one("sup")
                    )
                }
                (true, false) => format!("<munder>{sign}{}</munder>", one("sub")),
                (false, true) => format!("<mover>{sign}{}</mover>", one("sup")),
                (false, false) => sign,
            };
            sign + &one("e")
        }
        "d" => {
            let between = mark(&drawn("sepChr", "|"));
            format!(
                "{}{}{}",
                mark(&drawn("begChr", "(")),
                all("e").join(&between),
                mark(&drawn("endChr", ")"))
            )
        }
        "m" => {
            let rows = node.children().filter(|n| name(*n) == "mr");
            let rows = rows.map(|row| {
                let cells = row.children().filter(|n| name(*n) == "e");
                let cells = cells.map(|c| format!("<mtd>{}</mtd>", inside(c, depth)));
                format!("<mtr>{}</mtr>", cells.collect::<String>())
            });
            format!("<mtable>{}</mtable>", rows.collect::<String>())
        }
        "eqArr" => {
            let rows = all("e").into_iter();
            let rows = rows.map(|e| format!("<mtr><mtd>{e}</mtd></mtr>"));
            format!("<mtable>{}</mtable>", rows.collect::<String>())
        }
        "func" => format!("{}{}", one("fName"), one("e")),
        "limLow" => format!("<munder>{}{}</munder>", one("e"), one("lim")),
        "limUpp" => format!("<mover>{}{}</mover>", one("e"), one("lim")),
        "acc" => format!(
            "<mover>{}{}</mover>",
            one("e"),
            mark(&drawn("chr", "\u{302}"))
        ),
        "bar" if setting(node, "pos") == Some("top") => {
            format!("<mover>{}{}</mover>", one("e"), mark("\u{af}"))
        }
        "bar" => format!("<munder>{}{}</munder>", one("e"), mark("_")),
        "groupChr" => {
            let sign = mark(&drawn("chr", "\u{23df}"));
            if setting(node, "pos") == Some("top") {
                format!("<mover>{}{sign}</mover>", one("e"))
            } else {
                format!("<munder>{}{sign}</munder>", one("e"))
            }
        }
        "phant" if setting(node, "show").is_some() && !is_on(node, "show") => String::new(),
        // text struck out in a tracked change is no longer part of the equation
        "del" | "moveFrom" => String::new(),
        _ => group(&inside(node, depth)),
    }
}

/// One run of characters with the same look. Word keeps `x+1` as a single run, so it is taken
/// apart into the letters, numbers and signs that MathML tells apart.
fn run(node: Node<'_, '_>) -> String {
    let text: String = node
        .children()
        .filter(|n| name(*n) == "t")
        .filter_map(|n| n.text())
        .collect();
    let look = |key: &str| {
        node.children()
            .filter(|n| name(*n) == "rPr")
            .flat_map(|n| n.children())
            .find(|n| name(*n) == key)
    };
    if look("nor").is_some_and(|n| !matches!(attr(n, "val"), Some("0" | "off" | "false"))) {
        return format!("<mtext>{}</mtext>", escape(&text));
    }
    // upright letters in a row spell a name and slanted ones are separate quantities
    let upright = look("sty").is_some_and(|n| matches!(attr(n, "val"), Some("p" | "b")));
    let lined_up = node.ancestors().any(|n| name(n) == "eqArr");
    if lined_up {
        // in a list of equations an ampersand only says where the lines meet
        return tokens(&text.replace('&', ""), upright);
    }
    tokens(&text, upright)
}

fn tokens(text: &str, upright: bool) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut at = 0;
    let until = |from: usize, same: fn(char) -> bool| {
        from + chars[from..].iter().take_while(|&&c| same(c)).count()
    };
    // whether the last token needs its space kept, so two words or two numbers stay apart
    let mut apart = true;
    while at < chars.len() {
        let c = chars[at];
        if c.is_whitespace() {
            at = until(at, char::is_whitespace);
            let next = chars.get(at).is_none_or(|c| c.is_alphanumeric());
            // a typed space around a sign means nothing. One of a set width was put in on purpose
            if !c.is_ascii() || (apart && next) {
                out.push_str("<mspace/>");
            }
            continue;
        }
        let mut end = at + 1;
        let mut look = "";
        let tag = if c.is_ascii_digit() {
            end = until(at, |c| c.is_ascii_digit() || c == '.');
            // a full stop after the number ends the sentence
            while chars[end - 1] == '.' {
                end -= 1;
            }
            "mn"
        } else if c.is_alphabetic() {
            let word_end = until(at, char::is_alphabetic);
            let word: String = chars[at..word_end].iter().collect();
            // four letters in a row are a word someone typed. Fewer are usually a product
            if upright || word_end - at > 3 || FUNCTIONS.contains(&word.as_str()) {
                end = word_end;
                look = " mathvariant=\"normal\"";
            }
            "mi"
        } else {
            "mo"
        };
        apart = tag == "mn" || end - at > 1;
        let token: String = chars[at..end].iter().collect();
        out.push_str(&format!("<{tag}{look}>{}</{tag}>", escape(&token)));
        at = end;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse;

    fn math(inner: &str) -> String {
        let xml = format!("<oMath>{inner}</oMath>");
        equations(parse(&xml).unwrap().root_element())
    }

    #[test]
    fn a_run_is_taken_apart_into_letters_numbers_and_signs() {
        assert_eq!(
            math("<r><t>2x+1.5.</t></r>"),
            "<math><mn>2</mn><mi>x</mi><mo>+</mo><mn>1.5</mn><mo>.</mo></math>"
        );
        assert_eq!(
            math("<r><rPr><sty val='p'/></rPr><t>Re</t></r><r><t>sin ab</t></r>"),
            "<math><mi mathvariant=\"normal\">Re</mi><mi mathvariant=\"normal\">sin</mi><mspace/><mi>a</mi><mi>b</mi></math>"
        );
        assert_eq!(
            math("<r><t>error rate = 2 ab</t></r>"),
            "<math><mi mathvariant=\"normal\">error</mi><mspace/><mi mathvariant=\"normal\">rate</mi><mo>=</mo><mn>2</mn><mspace/><mi>a</mi><mi>b</mi></math>"
        );
        assert_eq!(
            math("<r><rPr><nor/></rPr><t>if a &lt; b</t></r>"),
            "<math><mtext>if a &lt; b</mtext></math>"
        );
    }

    #[test]
    fn defaults_left_out_of_the_file_are_filled_in() {
        assert_eq!(
            math("<d><e><r><t>x</t></r></e></d>"),
            "<math><mo>(</mo><mrow><mi>x</mi></mrow><mo>)</mo></math>"
        );
        assert!(
            math("<nary><naryPr><subHide/></naryPr><sup/><e><r><t>x</t></r></e></nary>")
                .starts_with("<math><mover><mo>\u{222b}</mo><mrow></mrow></mover>")
        );
        assert!(math("<rad><deg/><e><r><t>x</t></r></e></rad>").contains("<msqrt>"));
    }

    #[test]
    fn unknown_parts_keep_what_they_hold() {
        assert_eq!(
            math("<newThing><e><r><t>x</t></r></e></newThing>"),
            "<math><mrow><mrow><mi>x</mi></mrow></mrow></math>"
        );
        assert_eq!(math("<f><num/><den/></f>"), "");
    }

    #[test]
    fn deep_nesting_keeps_the_text() {
        let (open, close) = ("<rad><e>".repeat(400), "</e></rad>".repeat(400));
        let html = math(&format!("{open}<r><t>x+1</t></r>{close}"));
        assert!(html.contains("<mi>x</mi><mo>+</mo><mn>1</mn>"));
    }
}
