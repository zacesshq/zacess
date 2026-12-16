//! Natural speech for equations, units and the symbols electronics uses.
//!
//! The aim is how a lecturer says it: `V_{out}` is "V out", `x^2` is "x squared", `kΩ` is
//! "kilo-ohms". Every symbol has a spoken name, so a screen reader never falls silent or spells
//! out a code point.

use super::{Node, accent, bounded, parse};
use std::{cell::RefCell, collections::BTreeMap};

thread_local! {
    static MESSAGES: RefCell<BTreeMap<String,String>> = const { RefCell::new(BTreeMap::new()) };
}

/// A reader supplies its current catalogue. Native clients default to English.
pub fn set_messages(messages: BTreeMap<String, String>) {
    MESSAGES.with_borrow_mut(|current| *current = messages);
}

fn word(english: &str) -> String {
    MESSAGES.with_borrow(|messages| {
        messages
            .get(english)
            .cloned()
            .unwrap_or_else(|| english.into())
    })
}

// substitute once so a symbol from the document cannot introduce another placeholder
fn phrase(english: &str, values: &[(&str, &str)]) -> String {
    let template = word(english);
    let mut result = String::new();
    let mut rest = template.as_str();
    while let Some((before, tail)) = rest.split_once('{') {
        let Some((key, after)) = tail.split_once('}') else {
            break;
        };
        result.push_str(before);
        if let Some((_, value)) = values.iter().find(|(name, _)| *name == key) {
            result.push_str(value);
        }
        rest = after;
    }
    result.push_str(rest);
    result
}

/// Speaks an equation written as plain text or simple LaTeX.
pub fn speak(source: &str) -> String {
    speak_node(&parse(source))
}

/// Speaks a parsed equation.
pub fn speak_node(node: &Node) -> String {
    match node {
        Node::Number(n) => n.clone(),
        Node::Identifier(i) => identifier(i),
        Node::Operator(o) => word(operator(o)),
        Node::Text(t) => t.trim_start_matches('\\').to_string(),
        Node::Space => String::new(),
        Node::Row(items) => join(items.iter().enumerate().map(|(i, item)| {
            let matrix = |at: Option<usize>| {
                at.and_then(|at| items.get(at)).is_some_and(
                    |n| matches!(n, Node::Matrix(rows) if rows.iter().any(|r| r.len() > 1)),
                )
            };
            // the brackets around a matrix are how one is drawn and it already says where it ends
            let drawn = match item {
                Node::Operator(o) if matches!(o.as_str(), "(" | "[") => matrix(Some(i + 1)),
                Node::Operator(o) if matches!(o.as_str(), ")" | "]") => matrix(i.checked_sub(1)),
                _ => false,
            };
            let after_number = i > 0 && matches!(items[i - 1], Node::Number(_));
            match item {
                _ if drawn => String::new(),
                // after a number it is a prefix, as in 10 microfarads. Elsewhere it is a letter
                Node::Identifier(x) if x == "\u{3bc}" && !after_number => word("mu"),
                _ => speak_node(item),
            }
        })),
        Node::Sub { base, sub } => match bounded(base) {
            Some("limit") => {
                let towards = speak_node(sub).replacen(
                    &format!(" {} ", word("to")),
                    &format!(" {} ", word("approaches")),
                    1,
                );
                phrase("the limit as {towards} of", &[("towards", &towards)])
            }
            Some(name) => phrase(
                "the {name} over {part2} of",
                &[("name", &word(name)), ("part2", &speak_node(sub))],
            ),
            None => join([speak_node(base), lowered(sub)]),
        },
        Node::Sup { base, sup } => match bounded(base) {
            Some(name) => phrase(
                "the {name} to {part2} of",
                &[("name", &word(name)), ("part2", &speak_node(sup))],
            ),
            None => power(&speak_node(base), sup),
        },
        Node::SubSup { base, sub, sup } => match bounded(base) {
            Some(name) => phrase(
                "the {name} from {part2} to {part3} of",
                &[
                    ("name", &word(name)),
                    ("part2", &speak_node(sub)),
                    ("part3", &speak_node(sup)),
                ],
            ),
            None => power(&join([speak_node(base), lowered(sub)]), sup),
        },
        Node::Frac {
            numerator,
            denominator,
        } => {
            let (n, d) = (speak_node(numerator), speak_node(denominator));
            if is_simple(numerator) && is_simple(denominator) {
                phrase("{n} over {d}", &[("n", &n), ("d", &d)])
            } else {
                phrase(
                    "the fraction {n} over {d} end fraction",
                    &[("n", &n), ("d", &d)],
                )
            }
        }
        Node::Sqrt(inner) => root(&word("square"), inner),
        Node::Root { degree, radicand } => match speak_node(degree).as_str() {
            "2" => root(&word("square"), radicand),
            "3" => root(&word("cube"), radicand),
            n if n.chars().all(|c| c.is_ascii_digit()) => {
                root(&phrase("{n}th", &[("n", n)]), radicand)
            }
            n => root(n, radicand),
        },
        Node::Over { base, mark } => {
            let base = speak_node(base);
            match accent(mark) {
                Some(("vec", ..)) => phrase("vector {base}", &[("base", &base)]),
                Some(("ddot", ..)) => phrase("{base} double dot", &[("base", &base)]),
                Some((name, ..)) => {
                    phrase("{base} {name}", &[("base", &base), ("name", &word(name))])
                }
                None => phrase(
                    "{base} with {part2} above",
                    &[("base", &base), ("part2", &speak_node(mark))],
                ),
            }
        }
        Node::Under { base, mark } if matches!(&**mark, Node::Operator(o) if o == "_") => {
            phrase("{part1} underlined", &[("part1", &speak_node(base))])
        }
        Node::Under { base, mark } => phrase(
            "{part1} with {part2} below",
            &[("part1", &speak_node(base)), ("part2", &speak_node(mark))],
        ),
        Node::Matrix(rows) => {
            let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
            let (name, end) = if columns > 1 {
                (
                    phrase(
                        "{part1} by {columns} matrix",
                        &[
                            ("part1", &rows.len().to_string()),
                            ("columns", &columns.to_string()),
                        ],
                    ),
                    word("end matrix"),
                )
            } else {
                (
                    phrase("{part1} rows", &[("part1", &rows.len().to_string())]),
                    word("end rows"),
                )
            };
            let rows = rows.iter().enumerate().map(|(i, row)| {
                let cells: Vec<String> = row.iter().map(speak_node).collect();
                phrase(
                    "row {part1}, {part2}",
                    &[
                        ("part1", &(i + 1).to_string()),
                        ("part2", &cells.join(", ")),
                    ],
                )
            });
            format!("{name}, {}, {end}", rows.collect::<Vec<_>>().join(", "))
        }
    }
}

/// A root of more than one part says where it ends, so `\sqrt{x + 1}` and `\sqrt{x} + 1` are heard
/// as different things.
fn root(kind: &str, inner: &Node) -> String {
    let end = if is_simple(inner) {
        String::new()
    } else {
        format!(" {}", word("end root"))
    };
    phrase(
        "the {kind} root of {part2}{end}",
        &[("kind", kind), ("part2", &speak_node(inner)), ("end", &end)],
    )
}

/// A subscript is said straight after its letter. One with a sign in it says where it ends, so
/// `x_{i + 1}` and `x_i + 1` are heard as different things.
fn lowered(sub: &Node) -> String {
    let spoken = speak_node(sub);
    match sub {
        Node::Row(items)
            if items
                .iter()
                .any(|i| matches!(i, Node::Operator(o) if o != ",")) =>
        {
            phrase("sub {spoken} end sub", &[("spoken", &spoken)])
        }
        // a mean or a sum would otherwise say micro for the letter that names it
        Node::Identifier(i) if i == "\u{3bc}" => word("mu"),
        _ => spoken,
    }
}

fn join(parts: impl IntoIterator<Item = String>) -> String {
    parts
        .into_iter()
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_simple(node: &Node) -> bool {
    match node {
        Node::Row(items) => items.len() <= 1 && items.iter().all(is_simple),
        Node::Number(_) | Node::Identifier(_) => true,
        _ => false,
    }
}

fn power(base: &str, exponent: &Node) -> String {
    let plain = match exponent {
        Node::Row(items) if items.len() == 1 => &items[0],
        other => other,
    };
    match plain {
        Node::Number(n) if n == "2" => phrase("{base} squared", &[("base", base)]),
        Node::Number(n) if n == "3" => phrase("{base} cubed", &[("base", base)]),
        // a lone sign marks the letter it sits on
        Node::Operator(o) if o == "\u{2217}" => phrase("{base} star", &[("base", base)]),
        Node::Operator(o)
            if matches!(
                o.as_str(),
                "\u{22a4}" | "\u{2032}" | "+" | "\u{2212}" | "\u{b0}"
            ) =>
        {
            format!("{base} {}", word(operator(o)))
        }
        // a sign in front is part of the number. A sum has to say where it ends
        Node::Row(items) if items.iter().skip(1).any(|i| matches!(i, Node::Operator(_))) => phrase(
            "{base} to the power {part2} end power",
            &[("base", base), ("part2", &speak_node(exponent))],
        ),
        _ => phrase(
            "{base} to the power {part2}",
            &[("base", base), ("part2", &speak_node(exponent))],
        ),
    }
}

fn identifier(text: &str) -> String {
    match text {
        "sin" => word("sine"),
        "cos" => word("cos"),
        "tan" => word("tan"),
        "ln" => word("natural log"),
        "log" => word("log"),
        "exp" => word("exp"),
        other => {
            let mut chars = other.chars();
            match (chars.next(), chars.next()) {
                (Some(c), None) => symbol(c).map(word).unwrap_or_else(|| c.to_string()),
                _ => other.to_string(),
            }
        }
    }
}

fn operator(text: &str) -> &str {
    let mut chars = text.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) => symbol(c).unwrap_or(text),
        _ => text,
    }
}

/// The spoken name of a maths or engineering symbol.
pub fn symbol(c: char) -> Option<&'static str> {
    Some(match c {
        '\u{2217}' => "times",
        '\u{2190}' => "left arrow",
        '\u{2194}' => "left and right arrow",
        '\u{21a6}' => "maps to",
        '\u{2223}' => "bar",
        '\u{22a4}' => "transpose",
        '\u{2245}' => "approximately equal to",
        '\u{2234}' => "therefore",
        '\u{2235}' => "because",
        '\u{2218}' => "of",
        '\u{2299}' => "circled dot",
        '\u{2297}' => "circled times",
        '\u{2308}' => "open ceiling",
        '\u{2309}' => "close ceiling",
        '\u{230a}' => "open floor",
        '\u{230b}' => "close floor",
        '\u{27e8}' => "open angle bracket",
        '\u{27e9}' => "close angle bracket",
        '_' => "underscore",
        // letters in a special shape, which many voices skip
        '\u{2102}' | '\u{1d49e}' => "C",
        '\u{1d49f}' => "D",
        '\u{1d53c}' | '\u{2130}' => "E",
        '\u{1d53d}' | '\u{2131}' => "F",
        '\u{210b}' => "H",
        '\u{2112}' => "L",
        '\u{2115}' | '\u{1d4a9}' => "N",
        '\u{2119}' => "P",
        '\u{211a}' => "Q",
        '\u{211d}' => "R",
        '\u{2124}' => "Z",
        '=' => "equals",
        '+' => "plus",
        '-' | '\u{2212}' => "minus",
        '\u{d7}' | '\u{22c5}' | '\u{b7}' | '\u{2219}' | '*' => "times",
        '/' | '\u{f7}' => "over",
        '\u{b1}' => "plus or minus",
        '<' => "less than",
        '>' => "greater than",
        '\u{2264}' => "less than or equal to",
        '\u{2265}' => "greater than or equal to",
        '\u{2260}' => "not equal to",
        '\u{2248}' => "approximately",
        '\u{221d}' => "proportional to",
        '\u{2192}' => "to",
        '(' => "open bracket",
        ')' => "close bracket",
        '[' => "open square bracket",
        ']' => "close square bracket",
        '|' => "bar",
        '%' => "percent",
        '\u{b0}' => "degrees",
        '\u{2032}' | '\'' => "prime",
        '\u{2033}' => "double prime",
        '{' => "open brace",
        '}' => "close brace",
        '!' => "factorial",
        '\u{2261}' => "identical to",
        '\u{223c}' => "similar to",
        '\u{226a}' => "much less than",
        '\u{226b}' => "much greater than",
        '\u{2213}' => "minus or plus",
        '\u{2208}' => "in",
        '\u{2209}' => "not in",
        '\u{2282}' => "subset of",
        '\u{2286}' => "subset of or equal to",
        '\u{222a}' => "union",
        '\u{2229}' => "intersection",
        '\u{2205}' => "empty set",
        '\u{2200}' => "for all",
        '\u{2203}' => "there exists",
        '\u{21d2}' => "implies",
        '\u{21d4}' => "if and only if",
        '\u{2202}' => "partial",
        '\u{220f}' => "product of",
        '\u{222c}' => "double integral of",
        '\u{222e}' => "contour integral of",
        '\u{2016}' => "double bar",
        '\u{2026}' | '\u{22ef}' => "and so on",
        '\u{221e}' => "infinity",
        '\u{2211}' => "sum of",
        '\u{222b}' => "integral of",
        '\u{221a}' => "square root of",
        '\u{2220}' => "angle",
        '\u{2225}' => "in parallel with",
        '\u{394}' | '\u{2206}' => "delta",
        '\u{2207}' => "nabla",
        '\u{3a9}' => "ohm",
        '\u{b5}' | '\u{3bc}' => "micro",
        '\u{3b1}' => "alpha",
        '\u{3b2}' => "beta",
        '\u{3b3}' => "gamma",
        '\u{3b4}' => "delta",
        '\u{3b5}' => "epsilon",
        '\u{3b6}' => "zeta",
        '\u{3b7}' => "eta",
        '\u{3b8}' | '\u{3d1}' => "theta",
        '\u{3ba}' => "kappa",
        '\u{3bb}' => "lambda",
        '\u{3bd}' => "nu",
        '\u{3be}' => "xi",
        '\u{3c0}' => "pi",
        '\u{3c1}' => "rho",
        '\u{3c3}' => "sigma",
        '\u{3c4}' => "tau",
        '\u{3c5}' => "upsilon",
        '\u{3c6}' | '\u{3d5}' => "phi",
        '\u{3c7}' => "chi",
        '\u{3c8}' => "psi",
        '\u{3c9}' => "omega",
        '\u{3f5}' => "epsilon",
        '\u{393}' => "capital gamma",
        '\u{398}' => "capital theta",
        '\u{39b}' => "capital lambda",
        '\u{3a6}' => "capital phi",
        '\u{3a8}' => "capital psi",
        '\u{3a3}' => "capital sigma",
        _ => return None,
    })
}

const PREFIXES: &[(char, &str)] = &[
    ('T', "tera"),
    ('G', "giga"),
    ('M', "mega"),
    ('k', "kilo"),
    ('m', "milli"),
    ('\u{b5}', "micro"),
    ('\u{3bc}', "micro"),
    ('u', "micro"),
    ('n', "nano"),
    ('p', "pico"),
];

const UNITS: &[(&str, &str)] = &[
    ("\u{3a9}", "ohms"),
    ("V", "volts"),
    ("A", "amps"),
    ("W", "watts"),
    ("Hz", "hertz"),
    ("F", "farads"),
    ("H", "henries"),
    ("s", "seconds"),
    ("m", "metres"),
    ("g", "grams"),
    ("J", "joules"),
    ("N", "newtons"),
    ("Pa", "pascals"),
    ("dB", "decibels"),
    ("rad", "radians"),
    ("K", "kelvin"),
    ("C", "coulombs"),
    ("T", "tesla"),
    ("Wb", "webers"),
];

/// Speaks a unit such as `kΩ`, `mA` or `Hz`. Returns `None` for text that is not a unit.
pub fn speak_unit(token: &str) -> Option<String> {
    let token = token.trim_end_matches(['.', ',', ';', ':']);
    if let Some((_, name)) = UNITS.iter().find(|(u, _)| *u == token) {
        return Some(word(name));
    }
    let mut chars = token.chars();
    let first = chars.next()?;
    let rest: String = chars.collect();
    let (_, prefix) = PREFIXES.iter().find(|(p, _)| *p == first)?;
    let (_, name) = UNITS.iter().find(|(u, _)| *u == rest)?;
    Some(phrase(
        "{prefix}-{name}",
        &[("prefix", &word(prefix)), ("name", &word(name))],
    ))
}

/// Speaks a value with its unit, such as `4.7 kΩ` as "4.7 kilo-ohms".
pub fn speak_quantity(value: &str, unit: &str) -> String {
    match speak_unit(unit) {
        Some(spoken) => format!("{value} {spoken}"),
        None => format!("{value} {unit}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subscripts_read_naturally_and_powers_as_a_lecturer_says_them() {
        assert_eq!(speak("V_{out} = I R"), "V out equals I R");
        assert_eq!(speak("P = I^2 R"), "P equals I squared R");
        assert_eq!(speak("V^3"), "V cubed");
        assert_eq!(speak("e^{j \\omega t}"), "e to the power j omega t");
        assert_eq!(speak("x_1^2"), "x 1 squared");
    }

    #[test]
    fn fractions_roots_and_functions() {
        assert_eq!(speak("\\frac{1}{2}"), "1 over 2");
        assert_eq!(
            speak("\\frac{R_2}{R_1 + R_2}"),
            "the fraction R 2 over R 1 plus R 2 end fraction"
        );
        assert_eq!(speak("\\sqrt{2} \\pi"), "the square root of 2 pi");
        assert_eq!(
            speak("sin(\\theta) \\approx \\theta"),
            "sine open bracket theta close bracket approximately theta"
        );
    }

    #[test]
    fn bounds_accents_and_matrices_are_said_in_words() {
        assert_eq!(
            speak("\\sum_{i=1}^{n} i^2"),
            "the sum from i equals 1 to n of i squared"
        );
        assert_eq!(speak("\\int_0^1 x dx"), "the integral from 0 to 1 of x d x");
        assert_eq!(
            speak("\\lim_{x \\to 0} f(x)"),
            "the limit as x approaches 0 of f open bracket x close bracket"
        );
        assert_eq!(speak("\\bar{x} = \\vec{F}"), "x bar equals vector F");
        assert_eq!(
            speak("\\begin{matrix}1 & 0 \\\\ 0 & 1\\end{matrix}"),
            "2 by 2 matrix, row 1, 1, 0, row 2, 0, 1, end matrix"
        );
        assert_eq!(
            speak("A = (\\begin{matrix}1 & 0 \\\\ 0 & 1\\end{matrix})"),
            "A equals 2 by 2 matrix, row 1, 1, 0, row 2, 0, 1, end matrix"
        );
        assert_eq!(
            speak("\\begin{matrix}x \\\\ y\\end{matrix}"),
            "2 rows, row 1, x, row 2, y, end rows"
        );
    }

    #[test]
    fn a_mark_on_a_letter_is_not_a_power() {
        assert_eq!(speak("V^*(s)"), "V star open bracket s close bracket");
        assert_eq!(speak("w^{\\top}"), "w transpose");
        assert_eq!(speak("s^{\\prime} + f'"), "s prime plus f prime");
        assert_eq!(
            speak("\\mu + 10 \\mu F + x_\\mu"),
            "mu plus 10 micro F plus x mu"
        );
        assert_eq!(speak("\u{1d53c}"), "E");
    }

    #[test]
    fn a_listener_hears_where_a_subscript_ends() {
        assert_eq!(speak("x_{i+1}"), "x sub i plus 1 end sub");
        assert_eq!(speak("x_i + 1"), "x i plus 1");
    }

    #[test]
    fn a_listener_hears_where_a_root_or_a_power_ends() {
        assert_eq!(
            speak("\\sqrt{x + 1}"),
            "the square root of x plus 1 end root"
        );
        assert_eq!(speak("\\sqrt{x} + 1"), "the square root of x plus 1");
        assert_eq!(speak("\\sqrt[3]{x}"), "the cube root of x");
        assert_eq!(speak("\\sqrt[4]{x}"), "the 4th root of x");
        assert_eq!(speak("x^{n+1}"), "x to the power n plus 1 end power");
        assert_eq!(speak("x^{-1}"), "x to the power minus 1");
    }

    #[test]
    fn engineering_symbols_and_units_have_names() {
        assert_eq!(
            speak("Z = R \\angle 45\u{b0}"),
            "Z equals R angle 45 degrees"
        );
        assert_eq!(speak("R_1 \\parallel R_2"), "R 1 in parallel with R 2");
        assert_eq!(speak("12 \u{b1} 5%"), "12 plus or minus 5 percent");
        assert_eq!(speak_unit("k\u{3a9}").as_deref(), Some("kilo-ohms"));
        assert_eq!(speak_unit("mA").as_deref(), Some("milli-amps"));
        assert_eq!(speak_unit("\u{b5}F").as_deref(), Some("micro-farads"));
        assert_eq!(speak_unit("Hz").as_deref(), Some("hertz"));
        assert_eq!(speak_unit("hello"), None);
        assert_eq!(speak_quantity("4.7", "k\u{3a9}"), "4.7 kilo-ohms");
        assert_eq!(speak_quantity("3", "apples"), "3 apples");
    }
}
