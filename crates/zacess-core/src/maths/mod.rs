//! Equations as structure: parsed from plain text or simple LaTeX into a tree that can be rendered
//! as MathML, spoken naturally and walked piece by piece from the keyboard.
//!
//! The parser covers what lecture material mostly needs: identifiers, numbers, operators,
//! subscripts, superscripts, fractions, roots, accents, matrices, Greek letters, common functions
//! and the symbols electronics uses. Anything it does not understand is kept as text, so nothing is
//! lost. [`to_latex`] writes a tree back in the same language, which is how equations from Word,
//! PowerPoint and web pages are stored.

pub mod speech;

use crate::export::escape;
use serde::{Deserialize, Serialize};

/// One piece of an equation.
#[derive(Debug, Clone, PartialEq)]
pub enum Node {
    Number(String),
    Identifier(String),
    Operator(String),
    Text(String),
    Space,
    Row(Vec<Node>),
    Sub {
        base: Box<Node>,
        sub: Box<Node>,
    },
    Sup {
        base: Box<Node>,
        sup: Box<Node>,
    },
    SubSup {
        base: Box<Node>,
        sub: Box<Node>,
        sup: Box<Node>,
    },
    Frac {
        numerator: Box<Node>,
        denominator: Box<Node>,
    },
    Sqrt(Box<Node>),
    /// A root with a degree, such as a cube root.
    Root {
        degree: Box<Node>,
        radicand: Box<Node>,
    },
    /// A mark or a label above the base, such as the bar of a mean.
    Over {
        base: Box<Node>,
        mark: Box<Node>,
    },
    Under {
        base: Box<Node>,
        mark: Box<Node>,
    },
    /// Rows of cells. Rows of one cell each are lines set under one another.
    Matrix(Vec<Vec<Node>>),
}

impl Node {
    /// The parts a reader can step into, in reading order.
    pub fn children(&self) -> Vec<&Node> {
        match self {
            Node::Row(items) => items.iter().collect(),
            Node::Sub { base, sub } => vec![base, sub],
            Node::Sup { base, sup } => vec![base, sup],
            Node::SubSup { base, sub, sup } => vec![base, sub, sup],
            Node::Frac {
                numerator,
                denominator,
            } => vec![numerator, denominator],
            Node::Sqrt(inner) => vec![inner],
            Node::Root { degree, radicand } => vec![degree, radicand],
            Node::Over { base, mark } | Node::Under { base, mark } => vec![base, mark],
            Node::Matrix(rows) => rows.iter().flatten().collect(),
            _ => Vec::new(),
        }
    }

    /// What kind of part this is, for announcing where the reader is.
    pub fn role(&self) -> &'static str {
        match self {
            Node::Number(_) => "number",
            Node::Identifier(_) => "identifier",
            Node::Operator(_) => "operator",
            Node::Text(_) => "text",
            Node::Space => "space",
            Node::Row(_) => "expression",
            Node::Sub { .. } => "subscript",
            Node::Sup { .. } => "superscript",
            Node::SubSup { .. } => "subscript and superscript",
            Node::Frac { .. } => "fraction",
            Node::Sqrt(_) => "square root",
            Node::Root { .. } => "root",
            Node::Over { .. } => "mark above",
            Node::Under { .. } => "mark below",
            Node::Matrix(_) => "matrix",
        }
    }

    /// What the child at an index is to this node, as `children` orders them.
    fn place_of(&self, index: usize) -> Option<&'static str> {
        let places: &[&'static str] = match self {
            Node::Sub { .. } => &["base", "subscript"],
            Node::Sup { .. } => &["base", "superscript"],
            Node::SubSup { .. } => &["base", "subscript", "superscript"],
            Node::Frac { .. } => &["numerator", "denominator"],
            Node::Sqrt(_) => &["radicand"],
            Node::Root { .. } => &["degree", "radicand"],
            Node::Over { .. } => &["base", "mark above"],
            Node::Under { .. } => &["base", "mark below"],
            Node::Matrix(_) => return Some("cell"),
            _ => &[],
        };
        places.get(index).copied()
    }

    /// The node at a path of child indexes from this one.
    pub fn at(&self, path: &[usize]) -> Option<&Node> {
        let mut node = self;
        for &i in path {
            node = *node.children().get(i)?;
        }
        Some(node)
    }
}

impl Node {
    /// Whether bounds belong to this, as they do to a sum, an integral or a limit.
    pub(crate) fn takes_bounds(&self) -> bool {
        bounded(self).is_some()
    }

    /// Something written above a base: the upper bound of a sum or a mark such as a bar.
    pub(crate) fn over(base: Node, mark: Node) -> Node {
        let base = Box::new(base);
        let mark = Box::new(mark);
        if base.takes_bounds() {
            Node::Sup { base, sup: mark }
        } else {
            Node::Over { base, mark }
        }
    }

    /// Something written below a base: the lower bound of a sum or a limit. It can also be a label.
    pub(crate) fn under(base: Node, mark: Node) -> Node {
        let base = Box::new(base);
        let mark = Box::new(mark);
        if base.takes_bounds() {
            Node::Sub { base, sub: mark }
        } else {
            Node::Under { base, mark }
        }
    }
}

/// A letter from the mathematical alphabets that Word and some pages write, such as an italic `x`
/// with a code of its own, as the plain letter. Script and double-struck letters keep their shape,
/// because there it changes the meaning.
fn plain_letter(c: char) -> char {
    let code = c as u32;
    let latin = |start: u32| {
        let at = ((code - start) % 52) as u8;
        char::from(if at < 26 { b'A' + at } else { b'a' + at - 26 })
    };
    match code {
        // the italic h was already in Unicode, so its place in the alphabet is empty
        0x210e => 'h',
        0x1d400..=0x1d49b => latin(0x1d400),
        0x1d5a0..=0x1d66f => latin(0x1d5a0),
        0x1d6a8..=0x1d7c9 => {
            const GREEK: &str = "\u{391}\u{392}\u{393}\u{394}\u{395}\u{396}\u{397}\u{398}\u{399}\u{39a}\u{39b}\u{39c}\u{39d}\u{39e}\u{39f}\u{3a0}\u{3a1}\u{398}\u{3a3}\u{3a4}\u{3a5}\u{3a6}\u{3a7}\u{3a8}\u{3a9}\u{2207}\u{3b1}\u{3b2}\u{3b3}\u{3b4}\u{3b5}\u{3b6}\u{3b7}\u{3b8}\u{3b9}\u{3ba}\u{3bb}\u{3bc}\u{3bd}\u{3be}\u{3bf}\u{3c0}\u{3c1}\u{3c2}\u{3c3}\u{3c4}\u{3c5}\u{3c6}\u{3c7}\u{3c8}\u{3c9}\u{2202}\u{3b5}\u{3b8}\u{3ba}\u{3c6}\u{3c1}\u{3c0}";
            GREEK
                .chars()
                .nth(((code - 0x1d6a8) % 58) as usize)
                .unwrap_or(c)
        }
        0x1d7ce..=0x1d7ff => char::from(b'0' + ((code - 0x1d7ce) % 10) as u8),
        _ => c,
    }
}

/// The letters of a subscript as one name where they spell one, such as the `out` of an output
/// voltage. Word and most pages write each letter by itself, so `out` looks like three quantities.
pub(crate) fn subscript_name(node: Node) -> Node {
    let Node::Row(items) = &node else {
        return node;
    };
    let mut name = String::new();
    for item in items {
        match item {
            Node::Identifier(i) if i.len() == 1 && i.is_ascii() => name.push_str(i),
            _ => return node,
        }
    }
    // letters from i to n count things, as in the element of a tensor
    let counts = name.chars().all(|c| ('i'..='n').contains(&c));
    if name == "in" || FUNCTIONS.contains(&name.as_str()) || (name.len() > 2 && !counts) {
        Node::Identifier(name)
    } else {
        node
    }
}

/// The text of one MathML token as the node [`parse`] gives for the same thing, so an equation is
/// the same wherever it came from.
pub(crate) fn symbol(text: &str) -> Node {
    if !text.is_empty() && text.chars().all(|c| c.is_whitespace() && !c.is_ascii()) {
        // a space of a set width was put there on purpose
        return Node::Space;
    }
    let text: String = text
        .trim()
        .chars()
        // invisible operators say how parts relate and draw nothing
        .filter(|c| {
            !matches!(
                c,
                '\u{200b}' | '\u{2061}'..='\u{2064}' | '\u{fe0e}' | '\u{fe0f}'
            )
        })
        .map(plain_letter)
        .collect();
    let mut letters = text.chars();
    match (letters.next(), letters.next()) {
        (None, _) => return Node::Row(Vec::new()),
        (Some(c), None) if !c.is_alphanumeric() => {
            return Node::Operator(match c {
                '-' => "\u{2212}".to_string(),
                '*' => "\u{22c5}".to_string(),
                '\'' => "\u{2032}".to_string(),
                '~' => "\u{223c}".to_string(),
                c => c.to_string(),
            });
        }
        _ => {}
    }
    if text.chars().all(|c| c.is_ascii_digit() || c == '.') && text.contains(|c| c != '.') {
        Node::Number(text)
    } else if text.chars().all(char::is_alphabetic) {
        Node::Identifier(text)
    } else if text.chars().any(char::is_alphanumeric) {
        Node::Text(text)
    } else {
        Node::Row(text.chars().map(|c| symbol(&c.to_string())).collect())
    }
}

/// Parses an equation. The result is always a [`Node::Row`].
pub fn parse(source: &str) -> Node {
    let tokens = tokenise(source);
    let mut pos = Cursor { at: 0, depth: 0 };
    Node::Row(parse_sequence(&tokens, &mut pos, |_| false).0)
}

/// How deep one part can sit inside another. Real equations stay under ten. A file written to nest
/// thousands would use up the stack, which closes the app.
const DEEPEST: usize = 64;

struct Cursor {
    at: usize,
    depth: usize,
}

/// Letters and signs by LaTeX command. Where two commands draw the same character, the first is the
/// one written.
const COMMANDS: &[(&str, char)] = &[
    ("alpha", '\u{3b1}'),
    ("beta", '\u{3b2}'),
    ("gamma", '\u{3b3}'),
    ("delta", '\u{3b4}'),
    ("epsilon", '\u{3b5}'),
    ("zeta", '\u{3b6}'),
    ("eta", '\u{3b7}'),
    ("theta", '\u{3b8}'),
    ("kappa", '\u{3ba}'),
    ("lambda", '\u{3bb}'),
    ("mu", '\u{3bc}'),
    ("nu", '\u{3bd}'),
    ("xi", '\u{3be}'),
    ("pi", '\u{3c0}'),
    ("rho", '\u{3c1}'),
    ("sigma", '\u{3c3}'),
    ("tau", '\u{3c4}'),
    ("phi", '\u{3c6}'),
    ("chi", '\u{3c7}'),
    ("psi", '\u{3c8}'),
    ("omega", '\u{3c9}'),
    ("Gamma", '\u{393}'),
    ("Delta", '\u{394}'),
    ("Theta", '\u{398}'),
    ("Lambda", '\u{39b}'),
    ("Phi", '\u{3a6}'),
    ("Psi", '\u{3a8}'),
    ("Omega", '\u{3a9}'),
    ("sum", '\u{2211}'),
    ("Sigma", '\u{2211}'),
    ("prod", '\u{220f}'),
    ("int", '\u{222b}'),
    ("iint", '\u{222c}'),
    ("oint", '\u{222e}'),
    ("partial", '\u{2202}'),
    ("nabla", '\u{2207}'),
    ("infty", '\u{221e}'),
    ("times", '\u{d7}'),
    ("cdot", '\u{22c5}'),
    ("ast", '\u{2217}'),
    ("prime", '\u{2032}'),
    ("top", '\u{22a4}'),
    ("mid", '\u{2223}'),
    ("cong", '\u{2245}'),
    ("therefore", '\u{2234}'),
    ("leftarrow", '\u{2190}'),
    ("subset", '\u{2282}'),
    ("subseteq", '\u{2286}'),
    ("circ", '\u{2218}'),
    ("div", '\u{f7}'),
    ("pm", '\u{b1}'),
    ("mp", '\u{2213}'),
    ("leq", '\u{2264}'),
    ("le", '\u{2264}'),
    ("geq", '\u{2265}'),
    ("ge", '\u{2265}'),
    ("neq", '\u{2260}'),
    ("ne", '\u{2260}'),
    ("approx", '\u{2248}'),
    ("equiv", '\u{2261}'),
    ("sim", '\u{223c}'),
    ("propto", '\u{221d}'),
    ("to", '\u{2192}'),
    ("rightarrow", '\u{2192}'),
    ("Rightarrow", '\u{21d2}'),
    ("angle", '\u{2220}'),
    ("parallel", '\u{2225}'),
    ("in", '\u{2208}'),
    ("notin", '\u{2209}'),
    ("cup", '\u{222a}'),
    ("cap", '\u{2229}'),
    ("bigcup", '\u{22c3}'),
    ("bigcap", '\u{22c2}'),
    ("forall", '\u{2200}'),
    ("exists", '\u{2203}'),
    ("dots", '\u{2026}'),
    ("ldots", '\u{2026}'),
    ("cdots", '\u{22ef}'),
];

/// The command that draws a character, so the source also works in other LaTeX tools.
fn command_for(c: char) -> Option<&'static str> {
    COMMANDS
        .iter()
        .find(|(_, drawn)| *drawn == c)
        .map(|(command, _)| *command)
}

/// Accents by LaTeX command, the mark MathML draws and the form that joins onto a letter.
const ACCENTS: &[(&str, &str, char)] = &[
    ("bar", "\u{af}", '\u{304}'),
    ("hat", "^", '\u{302}'),
    ("tilde", "~", '\u{303}'),
    ("vec", "\u{2192}", '\u{20d7}'),
    ("dot", "\u{2d9}", '\u{307}'),
    ("ddot", "\u{a8}", '\u{308}'),
];

/// The accent a mark above a letter stands for. Word writes the joining form and web pages write
/// several look-alikes.
fn accent(mark: &Node) -> Option<&'static (&'static str, &'static str, char)> {
    let Node::Operator(mark) = mark else {
        return None;
    };
    let mark = match mark.as_str() {
        "\u{305}" | "\u{203e}" | "\u{2015}" => "\u{af}",
        "\u{2c6}" => "^",
        "\u{2dc}" | "\u{223c}" => "~",
        "\u{21c0}" => "\u{2192}",
        other => other,
    };
    ACCENTS
        .iter()
        .find(|(_, drawn, joining)| *drawn == mark || mark.chars().eq([*joining]))
}

/// What a large operator or a limit is called when bounds hang off it.
fn bounded(node: &Node) -> Option<&'static str> {
    Some(match node {
        Node::Operator(o) => match o.as_str() {
            "\u{2211}" => "sum",
            "\u{220f}" => "product",
            "\u{222b}" => "integral",
            "\u{222c}" => "double integral",
            "\u{222e}" => "contour integral",
            "\u{22c3}" => "union",
            "\u{22c2}" => "intersection",
            _ => return None,
        },
        Node::Identifier(i) => match i.as_str() {
            "lim" => "limit",
            "max" => "maximum",
            "min" => "minimum",
            "argmax" => "arg max",
            "argmin" => "arg min",
            "sup" => "least upper bound",
            "inf" => "greatest lower bound",
            _ => return None,
        },
        _ => return None,
    })
}

/// Bounds sit above and below everything that takes them apart from an integral.
fn stacks_bounds(base: &Node) -> bool {
    bounded(base).is_some_and(|name| !name.ends_with("integral"))
}

/// An equation as simple LaTeX that [`parse`] reads back as the same equation.
pub fn to_latex(node: &Node) -> String {
    match node {
        Node::Number(n) => n.clone(),
        Node::Identifier(i) if FUNCTIONS.contains(&i.as_str()) => format!("\\{i}"),
        Node::Identifier(i) if i.chars().count() == 1 => i
            .chars()
            .next()
            .and_then(command_for)
            .map_or_else(|| i.clone(), |command| format!("\\{command}")),
        Node::Identifier(i) => format!("\\operatorname{{{}}}", escape_text(i)),
        Node::Operator(o) => o
            .chars()
            .filter(|c| !c.is_whitespace())
            .map(|c| match c {
                '\\' => "\\backslash ".to_string(),
                '{' | '}' | '_' | '^' | '&' | '%' | '#' | '$' => format!("\\{c}"),
                '\u{2212}' => "-".to_string(),
                '\u{2032}' => "'".to_string(),
                c => command_for(c).map_or_else(|| c.to_string(), |name| format!("\\{name}")),
            })
            .collect(),
        Node::Text(t) => format!("\\text{{{}}}", escape_text(t)),
        Node::Space => "\\,".to_string(),
        Node::Row(items) => items
            .iter()
            .map(|item| match item {
                Node::Row(inner) if inner.is_empty() => String::new(),
                Node::Row(_) => braces(item),
                _ => to_latex(item),
            })
            .filter(|piece| !piece.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
        Node::Sub { base, sub } => format!("{}_{}", script_base(base), script(sub)),
        Node::Sup { base, sup } => format!("{}^{}", script_base(base), script(sup)),
        Node::SubSup { base, sub, sup } => {
            format!("{}_{}^{}", script_base(base), script(sub), script(sup))
        }
        Node::Frac {
            numerator,
            denominator,
        } => format!("\\frac{}{}", braces(numerator), braces(denominator)),
        Node::Sqrt(inner) => format!("\\sqrt{}", braces(inner)),
        Node::Root { degree, radicand } => {
            let mut degree = to_latex(degree);
            if degree.contains(']') {
                // the braces stop a bracket inside the degree from ending it
                degree = format!("{{{degree}}}");
            }
            format!("\\sqrt[{degree}]{}", braces(radicand))
        }
        Node::Over { base, mark } => match accent(mark) {
            Some((command, ..)) => format!("\\{command}{}", braces(base)),
            None => format!("\\overset{}{}", braces(mark), braces(base)),
        },
        Node::Under { base, mark } => format!("\\underset{}{}", braces(mark), braces(base)),
        Node::Matrix(rows) => {
            let rows: Vec<String> = rows
                .iter()
                .map(|row| row.iter().map(to_latex).collect::<Vec<_>>().join(" & "))
                .collect();
            format!("\\begin{{matrix}} {} \\end{{matrix}}", rows.join(" \\\\ "))
        }
    }
}

fn escape_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '\\' | '{' | '}') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

fn braces(node: &Node) -> String {
    format!("{{{}}}", to_latex(node))
}

fn script_base(node: &Node) -> String {
    match node {
        // without braces a second script would join the first one
        Node::Row(_) | Node::Sub { .. } | Node::Sup { .. } | Node::SubSup { .. } => braces(node),
        _ => to_latex(node),
    }
}

/// A script in braces. Plain letters in a script are read back as one name, so a name is written
/// bare and separate letters are kept apart by a pair of braces of their own.
fn script(node: &Node) -> String {
    let letter = |n: &Node| matches!(n, Node::Identifier(i) if i.len() == 1 && i.is_ascii());
    match node {
        Node::Identifier(i) if i.chars().all(|c| c.is_ascii_alphabetic()) => format!("{{{i}}}"),
        Node::Operator(o) if o == "\u{2032}" => "{\\prime}".to_string(),
        Node::Row(items) if items.len() > 1 && items.iter().all(letter) => {
            let rest: Vec<String> = items[1..].iter().map(to_latex).collect();
            format!("{{{} {}}}", braces(&items[0]), rest.join(" "))
        }
        _ => braces(node),
    }
}

/// An equation on one line of plain text, such as `x^2 = (a + b)/c`, for places that hold only
/// text. Brackets stand in for the layout, so no grouping is lost.
pub fn to_plain(node: &Node) -> String {
    match node {
        Node::Number(t) | Node::Identifier(t) | Node::Operator(t) => t.clone(),
        Node::Text(t) => t.trim_start_matches('\\').to_string(),
        Node::Space => " ".to_string(),
        Node::Row(items) => {
            let mut out = String::new();
            let mut previous: Option<&Node> = None;
            // whether the last item was a sign in front of a number rather than between two
            let mut leading = false;
            for item in items {
                let piece = to_plain(item);
                if piece.is_empty() || (piece == " " && out.ends_with(' ')) {
                    continue;
                }
                if *item != Node::Space
                    && previous.is_some_and(|p| needs_gap(p, item))
                    && !leading
                    && !out.ends_with(' ')
                {
                    out.push(' ');
                }
                out.push_str(&piece);
                leading = is_operator(item, "\u{2212}+\u{b1}\u{2213}")
                    && previous
                        .is_none_or(|p| matches!(p, Node::Operator(_)) && !is_operator(p, ")]}|!"));
                previous = Some(item);
            }
            out.trim().to_string()
        }
        Node::Sub { base, sub } => format!("{}_{}", to_plain(base), grouped(sub)),
        Node::Sup { base, sup } => format!("{}^{}", to_plain(base), grouped(sup)),
        Node::SubSup { base, sub, sup } => {
            format!("{}_{}^{}", to_plain(base), grouped(sub), grouped(sup))
        }
        Node::Frac {
            numerator,
            denominator,
        } => {
            let side = |node: &Node| match node {
                // a subscript belongs to its letter, so it needs no brackets of its own
                Node::Row(items) if matches!(items.as_slice(), [Node::Sub { .. }]) => {
                    to_plain(node)
                }
                Node::Sub { .. } => to_plain(node),
                _ => grouped(node),
            };
            format!("{}/{}", side(numerator), side(denominator))
        }
        Node::Sqrt(inner) => format!("\u{221a}{}", grouped(inner)),
        Node::Root { degree, radicand } => {
            format!("{}\u{221a}{}", grouped(degree), grouped(radicand))
        }
        Node::Over { base, mark } => match (accent(mark), to_plain(base)) {
            (Some((.., joining)), base) if base.chars().count() == 1 => format!("{base}{joining}"),
            (Some((name, ..)), base) => format!("{name}({base})"),
            (None, base) => format!("{base}^{}", grouped(mark)),
        },
        Node::Under { base, mark } => format!("{}_{}", to_plain(base), grouped(mark)),
        Node::Matrix(rows) => {
            let rows: Vec<String> = rows
                .iter()
                .map(|row| row.iter().map(to_plain).collect::<Vec<_>>().join(", "))
                .collect();
            format!("[{}]", rows.join("; "))
        }
    }
}

/// A part in brackets unless it is a single thing, so `1/(2a)` is never taken for `1/2` times `a`.
fn grouped(node: &Node) -> String {
    let text = to_plain(node);
    let single = match node {
        Node::Row(items) => items.len() <= 1,
        _ => true,
    };
    let word = text.chars().all(|c| c.is_alphanumeric() || c == '.');
    if single && (word || text.chars().count() == 1) {
        text
    } else {
        format!("({text})")
    }
}

fn is_operator(node: &Node, set: &str) -> bool {
    matches!(node, Node::Operator(o) if o.chars().all(|c| set.contains(c)))
}

fn needs_gap(left: &Node, right: &Node) -> bool {
    let bounds = match left {
        Node::Sub { base, .. } | Node::Sup { base, .. } | Node::SubSup { base, .. } => {
            base.takes_bounds()
        }
        _ => false,
    };
    if bounds {
        return true;
    }
    if is_operator(left, "([{|!'\u{2032}") || is_operator(right, ")]}|([{!,;.'\u{2032}%\u{b0}") {
        // a sign still stands clear of the bracket after it, as in `a + (b)`
        return matches!(left, Node::Operator(_))
            && !is_operator(left, "([{|!'\u{2032})]}")
            && is_operator(right, "([{|");
    }
    fn spaced(node: &Node) -> bool {
        match node {
            Node::Operator(_) | Node::Text(_) | Node::Matrix(_) | Node::Frac { .. } => true,
            Node::Identifier(i) => i.chars().count() > 1,
            Node::Sub { base, .. } | Node::Sup { base, .. } | Node::SubSup { base, .. } => {
                spaced(base)
            }
            _ => false,
        }
    }
    spaced(left) || spaced(right)
}

/// Whether a part is a function written by name, such as `sin` or a limit with its bound.
fn is_function(node: &Node) -> bool {
    match node {
        Node::Identifier(i) => FUNCTIONS.contains(&i.as_str()),
        Node::Sub { base, .. } | Node::Sup { base, .. } | Node::SubSup { base, .. } => {
            is_function(base)
        }
        _ => false,
    }
}

/// Whether a part is drawn taller than a line of text.
fn is_tall(node: &Node) -> bool {
    match node {
        Node::Frac { .. } | Node::Matrix(_) => true,
        Node::Sub { base, .. } | Node::Sup { base, .. } | Node::SubSup { base, .. } => {
            base.takes_bounds() || is_tall(base)
        }
        Node::Over { .. } | Node::Under { .. } | Node::Sqrt(_) | Node::Root { .. } => {
            node.children().into_iter().any(is_tall)
        }
        Node::Row(items) => items.iter().any(is_tall),
        _ => false,
    }
}

fn draw_row(items: &[Node], here: Option<&Node>) -> String {
    let tall: Vec<bool> = items.iter().map(is_tall).collect();
    // a bracket grows to the tallest thing in its row, so one with only ordinary text inside is told
    // to keep its size when a fraction stands beside it
    let mut keep = vec![false; items.len()];
    if tall.contains(&true) {
        let mut open: Vec<usize> = Vec::new();
        for (i, item) in items.iter().enumerate() {
            if is_operator(item, "([{") {
                open.push(i);
            } else if is_operator(item, ")]}") {
                if let Some(start) = open.pop()
                    && !tall[start..i].contains(&true)
                {
                    keep[start] = true;
                    keep[i] = true;
                }
            } else if is_operator(item, "|") {
                let beside = |at: Option<usize>| at.and_then(|at| tall.get(at)) == Some(&true);
                keep[i] = !beside(i.checked_sub(1)) && !beside(Some(i + 1));
            }
        }
    }
    let mut out = String::new();
    for (i, item) in items.iter().enumerate() {
        let stands_alone = |n: &Node| matches!(n, Node::Operator(_) | Node::Space);
        if let Some(previous) = i.checked_sub(1).map(|at| &items[at])
            && !stands_alone(previous)
            && !stands_alone(item)
        {
            // a function name needs a little room, as in `2 sin x`. These two signs draw nothing:
            // one applies the function and the other multiplies
            if is_function(previous) {
                out.push_str("<mo rspace=\"0.17em\">\u{2061}</mo>");
            } else if is_function(item) {
                out.push_str("<mo rspace=\"0.17em\">\u{2062}</mo>");
            }
        }
        match item {
            Node::Operator(o) if keep[i] => {
                let sign = format!("<mo stretchy=\"false\">{}</mo>", escape(o));
                out.push_str(&marked(item, here, sign));
            }
            _ => out.push_str(&draw(item, here)),
        }
    }
    out
}

/// The inner MathML of an equation, without the `<math>` element.
pub fn to_mathml(node: &Node) -> String {
    draw(node, None)
}

/// Draws an equation with the part the reader is on, when there is one, inside a marked row. The part
/// is found by where it is in memory, since two parts can hold the same letters.
fn draw(node: &Node, here: Option<&Node>) -> String {
    marked(node, here, draw_inside(node, here))
}

fn marked(node: &Node, here: Option<&Node>, markup: String) -> String {
    match here {
        Some(part) if std::ptr::eq(node, part) => {
            format!("<mrow class=\"zc-part\">{markup}</mrow>")
        }
        _ => markup,
    }
}

fn draw_inside(node: &Node, here: Option<&Node>) -> String {
    match node {
        Node::Number(n) => format!("<mn>{}</mn>", escape(n)),
        Node::Identifier(i) => format!("<mi>{}</mi>", escape(i)),
        Node::Operator(o) => format!("<mo>{}</mo>", escape(o)),
        Node::Text(t) => format!("<mtext>{}</mtext>", escape(t)),
        Node::Space => "<mspace width=\"0.2em\"/>".to_string(),
        Node::Row(items) => format!("<mrow>{}</mrow>", draw_row(items, here)),
        Node::Sub { base, sub } => {
            let tag = if stacks_bounds(base) {
                "munder"
            } else {
                "msub"
            };
            format!("<{tag}>{}{}</{tag}>", draw(base, here), draw(sub, here))
        }
        Node::Sup { base, sup } => {
            let tag = if stacks_bounds(base) { "mover" } else { "msup" };
            format!("<{tag}>{}{}</{tag}>", draw(base, here), draw(sup, here))
        }
        Node::SubSup { base, sub, sup } => {
            let tag = if stacks_bounds(base) {
                "munderover"
            } else {
                "msubsup"
            };
            format!(
                "<{tag}>{}{}{}</{tag}>",
                draw(base, here),
                draw(sub, here),
                draw(sup, here)
            )
        }
        Node::Frac {
            numerator,
            denominator,
        } => {
            format!(
                "<mfrac>{}{}</mfrac>",
                draw(numerator, here),
                draw(denominator, here)
            )
        }
        Node::Sqrt(inner) => format!("<msqrt>{}</msqrt>", draw(inner, here)),
        Node::Root { degree, radicand } => {
            format!(
                "<mroot>{}{}</mroot>",
                draw(radicand, here),
                draw(degree, here)
            )
        }
        Node::Over { base, mark } => match accent(mark) {
            Some((_, drawn, _)) => {
                // one letter needs no wider mark and Safari draws a stretched one far too wide
                let single = match &**base {
                    Node::Row(items) => items.len() < 2,
                    _ => true,
                };
                let width = if single { " stretchy=\"false\"" } else { "" };
                let sign = marked(mark, here, format!("<mo{width}>{drawn}</mo>"));
                format!("<mover accent=\"true\">{}{sign}</mover>", draw(base, here))
            }
            None => format!("<mover>{}{}</mover>", draw(base, here), draw(mark, here)),
        },
        Node::Under { base, mark } => {
            format!("<munder>{}{}</munder>", draw(base, here), draw(mark, here))
        }
        Node::Matrix(rows) => format!(
            "<mtable>{}</mtable>",
            rows.iter()
                .map(|row| {
                    let cells: String = row
                        .iter()
                        .map(|cell| format!("<mtd>{}</mtd>", draw(cell, here)))
                        .collect();
                    format!("<mtr>{cells}</mtr>")
                })
                .collect::<String>()
        ),
    }
}

/// Steps through an equation one part at a time, the way arrow keys would.
///
/// `move_next` and `move_previous` move between siblings, `enter` steps into a part with inner
/// structure and `leave` steps back out. Each move reports what is now under the cursor.
#[derive(Debug, Clone)]
pub struct Navigator<'a> {
    root: &'a Node,
    path: Vec<usize>,
}

/// Where the navigator is and what it hears there.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Position {
    pub role: &'static str,
    /// What this part is to the one that holds it, such as the numerator of a fraction. Nothing for
    /// a part of a plain row.
    pub place: Option<&'static str>,
    pub speech: String,
    pub mathml: String,
    /// One-based index among the siblings and how many siblings there are.
    pub index: usize,
    pub of: usize,
    pub depth: usize,
    /// Whether `enter` has somewhere to go.
    pub has_parts: bool,
}

impl<'a> Navigator<'a> {
    /// Starts on the first part of a row. Anything else, such as a fraction by itself, is heard
    /// whole first, so the listener knows what they are stepping into.
    pub fn new(root: &'a Node) -> Self {
        let mut navigator = Navigator {
            root,
            path: Vec::new(),
        };
        if matches!(root, Node::Row(_)) {
            navigator.enter();
        }
        navigator
    }

    /// Picks up at a path kept from an earlier position. A path that leads nowhere starts again.
    pub fn at(root: &'a Node, path: &[usize]) -> Self {
        let start = Navigator::new(root);
        if path.len() < start.path.len() || root.at(path).is_none() {
            return start;
        }
        Navigator {
            root,
            path: path.to_vec(),
        }
    }

    pub fn path(&self) -> &[usize] {
        &self.path
    }

    pub fn current(&self) -> &'a Node {
        self.root.at(&self.path).unwrap_or(self.root)
    }

    fn parent(&self) -> Option<&'a Node> {
        let (_, parent) = self.path.split_last()?;
        self.root.at(parent)
    }

    /// The places among the siblings to stop at. Nothing in a row is heard for a space or an empty
    /// group, so both are passed over. An empty cell of a matrix is a stop, because a gap there
    /// means something.
    fn stops(node: &Node) -> Vec<usize> {
        let silent = |child: &Node| match child {
            Node::Space => true,
            Node::Row(items) => items.is_empty(),
            _ => false,
        };
        let in_a_row = matches!(node, Node::Row(_));
        node.children()
            .iter()
            .enumerate()
            .filter(|(_, child)| !(in_a_row && silent(child)))
            .map(|(i, _)| i)
            .collect()
    }

    /// Where the current part stands among the stops around it.
    fn among(&self) -> (Vec<usize>, usize) {
        let stops = self.parent().map(Self::stops).unwrap_or_default();
        let at = self
            .path
            .last()
            .and_then(|last| stops.iter().position(|stop| stop == last))
            .unwrap_or(0);
        (stops, at)
    }

    pub fn position(&self) -> Position {
        let node = self.current();
        let (stops, at) = self.among();
        Position {
            role: node.role(),
            place: self
                .parent()
                .zip(self.path.last())
                .and_then(|(parent, &index)| parent.place_of(index)),
            speech: speech::speak_node(node),
            mathml: to_mathml(node),
            index: at + 1,
            of: stops.len().max(1),
            depth: self.path.len(),
            has_parts: !Self::stops(node).is_empty(),
        }
    }

    fn move_by(&mut self, forward: bool) -> Position {
        let (stops, at) = self.among();
        let to = if forward {
            at.checked_add(1)
        } else {
            at.checked_sub(1)
        };
        if let Some(&stop) = to.and_then(|to| stops.get(to))
            && let Some(last) = self.path.last_mut()
        {
            *last = stop;
        }
        self.position()
    }

    /// Moves to the next sibling. Stays put at the end and says so through the position.
    pub fn move_next(&mut self) -> Position {
        self.move_by(true)
    }

    pub fn move_previous(&mut self) -> Position {
        self.move_by(false)
    }

    /// Steps into the current part, when it has parts of its own.
    pub fn enter(&mut self) -> Position {
        if let Some(&first) = Self::stops(self.current()).first() {
            self.path.push(first);
        }
        self.position()
    }

    /// Steps out to the part that holds the current one.
    pub fn leave(&mut self) -> Position {
        if self.path.len() > usize::from(matches!(self.root, Node::Row(_))) {
            self.path.pop();
        }
        self.position()
    }

    /// Reads the whole equation.
    pub fn whole(&self) -> String {
        speech::speak_node(self.root)
    }

    /// The whole equation with the current part inside a row of the class `zc-part`, so the
    /// interface can show where the reader is.
    pub fn marked_mathml(&self) -> String {
        draw(self.root, Some(self.current()))
    }
}

/// A move the reader asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Move {
    Next,
    Previous,
    Enter,
    Leave,
}

/// One stop of a walk through an equation, with the path that picks it up again.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Step {
    pub path: Vec<usize>,
    pub position: Position,
    /// The whole equation in words.
    pub whole: String,
    /// The whole equation with the current part marked.
    pub marked: String,
}

/// Walks an equation from its source. The interface keeps the path between moves, so nothing has to
/// stay in memory here.
pub fn step(source: &str, path: &[usize], to: Option<Move>) -> Step {
    let root = without_lone_groups(parse(source));
    let root = match root {
        Node::Row(_) => root,
        // a lone part sits in a row, so every path starts in the same way
        part => Node::Row(vec![part]),
    };
    let mut navigator = Navigator::at(&root, path);
    match to {
        Some(Move::Next) => navigator.move_next(),
        Some(Move::Previous) => navigator.move_previous(),
        Some(Move::Enter) => navigator.enter(),
        Some(Move::Leave) => navigator.leave(),
        None => navigator.position(),
    };
    Step {
        position: navigator.position(),
        path: navigator.path().to_vec(),
        whole: navigator.whole(),
        marked: navigator.marked_mathml(),
    }
}

/// Every sign, letter and number of an equation in reading order, each with the way down to it, such
/// as `numerator` then `superscript`. Two equations that look alike as plain text but differ in
/// structure differ here, which is what the quality suite measures.
pub fn parts(source: &str) -> Vec<(Vec<String>, String)> {
    fn walk(node: &Node, way: &mut Vec<String>, out: &mut Vec<(Vec<String>, String)>) {
        let mut below = |child: &Node, place: Option<String>| {
            let named = place.is_some();
            way.extend(place);
            walk(child, way, out);
            if named {
                way.pop();
            }
        };
        match node {
            Node::Space => {}
            Node::Number(x) | Node::Identifier(x) | Node::Operator(x) | Node::Text(x) => {
                out.push((way.clone(), x.clone()));
            }
            Node::Matrix(rows) => {
                for (r, row) in rows.iter().enumerate() {
                    for (c, cell) in row.iter().enumerate() {
                        below(cell, Some(format!("row {} column {}", r + 1, c + 1)));
                    }
                }
            }
            node => {
                for (i, child) in node.children().into_iter().enumerate() {
                    // what a script hangs from is read the same with and without the script
                    let place = node.place_of(i).filter(|place| *place != "base");
                    below(child, place.map(String::from));
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(&parse(source), &mut Vec::new(), &mut out);
    out
}

/// The same equation without braces around single parts, which would be a step that says nothing new.
fn without_lone_groups(node: Node) -> Node {
    let boxed = |node: Box<Node>| Box::new(without_lone_groups(*node));
    let all =
        |nodes: Vec<Node>| -> Vec<Node> { nodes.into_iter().map(without_lone_groups).collect() };
    match node {
        Node::Row(items) => unwrapped(Node::Row(all(items))),
        Node::Sub { base, sub } => Node::Sub {
            base: boxed(base),
            sub: boxed(sub),
        },
        Node::Sup { base, sup } => Node::Sup {
            base: boxed(base),
            sup: boxed(sup),
        },
        Node::SubSup { base, sub, sup } => Node::SubSup {
            base: boxed(base),
            sub: boxed(sub),
            sup: boxed(sup),
        },
        Node::Frac {
            numerator,
            denominator,
        } => Node::Frac {
            numerator: boxed(numerator),
            denominator: boxed(denominator),
        },
        Node::Sqrt(inner) => Node::Sqrt(boxed(inner)),
        Node::Root { degree, radicand } => Node::Root {
            degree: boxed(degree),
            radicand: boxed(radicand),
        },
        Node::Over { base, mark } => Node::Over {
            base: boxed(base),
            mark: boxed(mark),
        },
        Node::Under { base, mark } => Node::Under {
            base: boxed(base),
            mark: boxed(mark),
        },
        Node::Matrix(rows) => Node::Matrix(rows.into_iter().map(all).collect()),
        node => node,
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number(String),
    Letter(char),
    Word(String),
    Name(String),
    Text(String),
    Command(String),
    Begin(String),
    End,
    Operator(String),
    Sup,
    Sub,
    Open,
    Close,
    Paren(char),
}

const FUNCTIONS: &[&str] = &[
    "sin", "cos", "tan", "log", "ln", "exp", "max", "min", "lim", "det", "sinh", "cosh", "tanh",
];

fn tokenise(source: &str) -> Vec<Token> {
    let chars: Vec<char> = source.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            c if c.is_whitespace() => i += 1,
            '\\' => {
                let start = i + 1;
                let mut end = start;
                while end < chars.len() && chars[end].is_ascii_alphabetic() {
                    end += 1;
                }
                if end == start && end < chars.len() {
                    end += 1;
                }
                let name: String = chars[start..end].iter().collect();
                i = end;
                let text = match name.as_str() {
                    "text" | "mathrm" | "operatorname" | "begin" | "end" => {
                        raw_group(&chars, &mut i)
                    }
                    _ => None,
                };
                out.push(match (name.as_str(), text) {
                    ("text", Some(t)) => Token::Text(t),
                    ("mathrm" | "operatorname", Some(t)) => Token::Name(t),
                    ("begin", Some(t)) => Token::Begin(t),
                    ("end", Some(_)) => Token::End,
                    _ => Token::Command(name),
                });
            }
            '^' => {
                out.push(Token::Sup);
                i += 1;
            }
            '_' => {
                out.push(Token::Sub);
                i += 1;
            }
            '{' => {
                out.push(Token::Open);
                i += 1;
            }
            '}' => {
                out.push(Token::Close);
                i += 1;
            }
            '(' | ')' | '[' | ']' | '|' => {
                out.push(Token::Paren(c));
                i += 1;
            }
            c if c.is_ascii_digit() => {
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                    i += 1;
                }
                out.push(Token::Number(chars[start..i].iter().collect()));
            }
            c if c.is_alphabetic() => {
                let start = i;
                while i < chars.len() && chars[i].is_alphabetic() {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                if word.chars().count() == 1 {
                    out.push(Token::Letter(c));
                } else if FUNCTIONS.contains(&word.as_str()) {
                    out.push(Token::Word(word));
                } else {
                    // a run of letters is a product of variables unless it is a known function
                    out.extend(word.chars().map(Token::Letter));
                }
            }
            _ => {
                out.push(Token::Operator(c.to_string()));
                i += 1;
            }
        }
    }
    out
}

/// The text of a braced group exactly as written, with a backslash before each brace it holds.
fn raw_group(chars: &[char], at: &mut usize) -> Option<String> {
    let mut i = *at;
    if chars.get(i) != Some(&'{') {
        return None;
    }
    i += 1;
    let mut text = String::new();
    while let Some(&c) = chars.get(i) {
        match c {
            '}' => {
                *at = i + 1;
                return Some(text);
            }
            '\\' if i + 1 < chars.len() => {
                i += 1;
                text.push(chars[i]);
            }
            c => text.push(c),
        }
        i += 1;
    }
    None
}

/// Reads up to a token that `stop` accepts and takes that token too. Returns it, since a cell can
/// end in more than one way.
fn parse_sequence<'t>(
    tokens: &'t [Token],
    pos: &mut Cursor,
    stop: fn(&Token) -> bool,
) -> (Vec<Node>, Option<&'t Token>) {
    let mut items: Vec<Node> = Vec::new();
    let mut scripts = 0;
    while pos.at < tokens.len() {
        if stop(&tokens[pos.at]) {
            pos.at += 1;
            return (items, Some(&tokens[pos.at - 1]));
        }
        match &tokens[pos.at] {
            Token::Sup | Token::Sub => {
                let is_sup = tokens[pos.at] == Token::Sup;
                pos.at += 1;
                let script = parse_atom(tokens, pos).unwrap_or(Node::Row(Vec::new()));
                scripts += 1;
                if scripts > DEEPEST {
                    // each script wraps the last, so an endless run of them nests as well
                    items.push(script);
                    continue;
                }
                let base = items.pop().unwrap_or(Node::Row(Vec::new()));
                items.push(attach_script(base, script, is_sup));
            }
            _ => {
                if let Some(node) = parse_atom(tokens, pos) {
                    items.push(node);
                    scripts = 0;
                }
            }
        }
    }
    (items, None)
}

fn parse_matrix(tokens: &[Token], pos: &mut Cursor) -> Node {
    let ends_cell = |t: &Token| match t {
        Token::End => true,
        Token::Operator(o) => o == "&",
        Token::Command(c) => c == "\\",
        _ => false,
    };
    let mut rows = vec![Vec::new()];
    loop {
        let (cell, end) = parse_sequence(tokens, pos, ends_cell);
        if let Some(row) = rows.last_mut() {
            row.push(unwrapped(Node::Row(cell)));
        }
        match end {
            Some(Token::Operator(_)) => {}
            Some(Token::Command(_)) => rows.push(Vec::new()),
            _ => return Node::Matrix(rows),
        }
    }
}

/// Adds a script to a base, folding `x_1^2` into one node with both.
fn attach_script(base: Node, script: Node, is_sup: bool) -> Node {
    let script = lone_star(unwrapped(name_from_letters(script)));
    match (base, is_sup) {
        (Node::Sub { base, sub }, true) => Node::SubSup {
            base,
            sub,
            sup: Box::new(script),
        },
        (Node::Sup { base, sup }, false) => Node::SubSup {
            base,
            sub: Box::new(script),
            sup,
        },
        (base, true) => Node::Sup {
            base: Box::new(base),
            sup: Box::new(script),
        },
        (base, false) => Node::Sub {
            base: Box::new(base),
            sub: Box::new(script),
        },
    }
}

/// A star alone in a script marks the letter, as in the best value `V*`. It multiplies nothing.
pub(crate) fn lone_star(script: Node) -> Node {
    if is_operator(&script, "\u{22c5}") {
        Node::Operator("\u{2217}".into())
    } else {
        script
    }
}

/// Plain letters grouped in a script spell a name such as `out`, not a product of variables.
/// Greek letters stay separate, so `j\omega t` is still read symbol by symbol.
fn name_from_letters(script: Node) -> Node {
    match &script {
        Node::Row(items)
            if items.len() > 1
                && items
                    .iter()
                    .all(|i| matches!(i, Node::Identifier(x) if x.len() == 1 && x.is_ascii())) =>
        {
            Node::Identifier(
                items
                    .iter()
                    .map(|i| match i {
                        Node::Identifier(x) => x.as_str(),
                        _ => "",
                    })
                    .collect(),
            )
        }
        _ => script,
    }
}

fn parse_atom(tokens: &[Token], pos: &mut Cursor) -> Option<Node> {
    let token = tokens.get(pos.at)?;
    pos.at += 1;
    if pos.depth == DEEPEST {
        return flat_atom(token);
    }
    pos.depth += 1;
    let node = nested_atom(token, tokens, pos);
    pos.depth -= 1;
    node
}

/// A part past the deepest level. Its letters are kept and its structure is not.
fn flat_atom(token: &Token) -> Option<Node> {
    Some(match token {
        Token::Number(n) => Node::Number(n.clone()),
        Token::Letter(c) => Node::Identifier(c.to_string()),
        Token::Word(w) | Token::Name(w) | Token::Command(w) => Node::Identifier(w.clone()),
        Token::Text(t) | Token::Begin(t) => Node::Text(t.clone()),
        Token::Operator(o) => Node::Operator(o.clone()),
        Token::Paren(c) => Node::Operator(c.to_string()),
        Token::Open | Token::Close | Token::End | Token::Sup | Token::Sub => return None,
    })
}

fn nested_atom(token: &Token, tokens: &[Token], pos: &mut Cursor) -> Option<Node> {
    Some(match token {
        Token::Number(n) => Node::Number(n.clone()),
        Token::Letter(c) => Node::Identifier(c.to_string()),
        Token::Word(w) | Token::Name(w) => Node::Identifier(w.clone()),
        Token::Text(t) => Node::Text(t.clone()),
        Token::Begin(name) if name == "matrix" => parse_matrix(tokens, pos),
        Token::Begin(name) => Node::Text(name.clone()),
        Token::Operator(o) => Node::Operator(match o.as_str() {
            "-" => "\u{2212}".to_string(),
            "*" => "\u{22c5}".to_string(),
            "'" => "\u{2032}".to_string(),
            other => other.to_string(),
        }),
        Token::Open => Node::Row(parse_sequence(tokens, pos, |t| *t == Token::Close).0),
        Token::Close | Token::End | Token::Sup | Token::Sub => return None,
        Token::Paren(c) => Node::Operator(c.to_string()),
        Token::Command(name) => command(name, tokens, pos),
    })
}

/// What a command applies to. A missing part is an empty one, so the rest is still read.
fn argument(tokens: &[Token], pos: &mut Cursor) -> Box<Node> {
    Box::new(parse_atom(tokens, pos).unwrap_or(Node::Row(Vec::new())))
}

/// Braces around one thing group nothing, so `x^{2}` and `x^2` are the same equation.
fn unwrapped(node: Node) -> Node {
    match node {
        Node::Row(mut items) if items.len() == 1 => unwrapped(items.remove(0)),
        node => node,
    }
}

fn command(name: &str, tokens: &[Token], pos: &mut Cursor) -> Node {
    let ident = |s: &str| Node::Identifier(s.to_string());
    let op = |s: &str| Node::Operator(s.to_string());
    if let Some((_, mark, _)) = ACCENTS.iter().find(|(command, ..)| *command == name) {
        return Node::Over {
            base: argument(tokens, pos),
            mark: Box::new(op(mark)),
        };
    }
    match name {
        "frac" => Node::Frac {
            numerator: argument(tokens, pos),
            denominator: argument(tokens, pos),
        },
        "sqrt" if tokens.get(pos.at) == Some(&Token::Paren('[')) => {
            pos.at += 1;
            let degree = parse_sequence(tokens, pos, |t| *t == Token::Paren(']')).0;
            Node::Root {
                degree: Box::new(unwrapped(Node::Row(degree))),
                radicand: argument(tokens, pos),
            }
        }
        "sqrt" => Node::Sqrt(argument(tokens, pos)),
        "overset" => {
            let mark = argument(tokens, pos);
            Node::Over {
                base: argument(tokens, pos),
                mark,
            }
        }
        "underset" => {
            let mark = argument(tokens, pos);
            Node::Under {
                base: argument(tokens, pos),
                mark,
            }
        }
        n if FUNCTIONS.contains(&n) => ident(n),
        "{" | "}" | "_" | "^" | "&" | "%" | "#" | "$" => op(name),
        "backslash" => op("\\"),
        "left" | "right" => Node::Row(Vec::new()),
        "," | ";" | " " => Node::Space,
        other => match COMMANDS.iter().find(|(command, _)| *command == other) {
            Some((_, c)) if c.is_alphabetic() => ident(&c.to_string()),
            Some((_, c)) => op(&c.to_string()),
            None => Node::Text(format!("\\{other}")),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_identifiers_numbers_and_operators() {
        assert_eq!(
            to_mathml(&parse("V = IR")),
            "<mrow><mi>V</mi><mo>=</mo><mi>I</mi><mi>R</mi></mrow>"
        );
        assert_eq!(
            to_mathml(&parse("2.5 - x")),
            "<mrow><mn>2.5</mn><mo>\u{2212}</mo><mi>x</mi></mrow>"
        );
        assert_eq!(
            to_mathml(&parse("sin(x)")),
            "<mrow><mi>sin</mi><mo>(</mo><mi>x</mi><mo>)</mo></mrow>"
        );
    }

    #[test]
    fn parses_scripts_fractions_and_roots() {
        assert_eq!(
            to_mathml(&parse("x^2")),
            "<mrow><msup><mi>x</mi><mn>2</mn></msup></mrow>"
        );
        assert_eq!(
            to_mathml(&parse("V_{out}")),
            "<mrow><msub><mi>V</mi><mi>out</mi></msub></mrow>"
        );
        assert_eq!(
            to_mathml(&parse("x_1^2")),
            "<mrow><msubsup><mi>x</mi><mn>1</mn><mn>2</mn></msubsup></mrow>"
        );
        assert_eq!(
            to_mathml(&parse("x^2_1")),
            "<mrow><msubsup><mi>x</mi><mn>1</mn><mn>2</mn></msubsup></mrow>"
        );
        assert_eq!(
            to_mathml(&parse("\\frac{1}{2}")),
            "<mrow><mfrac><mrow><mn>1</mn></mrow><mrow><mn>2</mn></mrow></mfrac></mrow>"
        );
        assert_eq!(
            to_mathml(&parse("\\sqrt{2}\\pi")),
            "<mrow><msqrt><mrow><mn>2</mn></mrow></msqrt><mi>\u{3c0}</mi></mrow>"
        );
    }

    #[test]
    fn keeps_what_it_does_not_understand() {
        assert_eq!(
            to_mathml(&parse("\\unknown")),
            "<mrow><mtext>\\unknown</mtext></mrow>"
        );
        assert_eq!(
            to_mathml(&parse("a < b")),
            "<mrow><mi>a</mi><mo>&lt;</mo><mi>b</mi></mrow>"
        );
        assert_eq!(to_mathml(&parse("")), "<mrow></mrow>");
        assert_eq!(
            to_mathml(&parse("x^")),
            "<mrow><msup><mi>x</mi><mrow></mrow></msup></mrow>"
        );
    }

    #[test]
    fn latex_reads_back_as_the_same_equation() {
        for source in [
            "V_{out} = V_{in} \\frac{R_2}{R_1 + R_2}",
            "x = \\frac{- b \\pm \\sqrt{b^{2} - 4 a c}}{2 a}",
            "\\sum_{i = 1}^{n} i^{2}",
            "\\int_{0}^{\\infty} e^{- s t} d t",
            "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1",
            "\\sqrt[3]{x + 1} \\neq \\sqrt[{a [ b ]}]{x}",
            "\\bar{x} + \\vec{F} + \\ddot{y} + \\hat{p} + \\tilde{n} + \\dot{z}",
            "A = [ \\begin{matrix} a & b \\\\ c & d \\end{matrix} ]",
            "\\text{gain in \\{dB\\}} = 20 log x",
            "\\operatorname{Re} ( z ) \\& \\{ 1 , 2 \\}",
            "{x_{1}}^{2} + {x^{2}}^{3}",
            "f' + s^{\\prime} + V^{\\ast} = 16 \\%",
            "a_{{i} j} + a_{max}",
            "\\overset{\\text{def}}{=} + \\underset{n}{X}",
        ] {
            let first = parse(source);
            let written = to_latex(&first);
            assert_eq!(parse(&written), first, "{source} became {written}");
            assert_eq!(to_latex(&parse(&written)), written);
        }
    }

    #[test]
    fn bounds_stack_on_sums_and_limits_but_not_on_integrals() {
        assert!(to_mathml(&parse("\\sum_{i=1}^{n}")).contains("<munderover><mo>\u{2211}</mo>"));
        assert!(to_mathml(&parse("\\lim_{x \\to 0}")).contains("<munder><mi>lim</mi>"));
        assert!(to_mathml(&parse("\\int_a^b")).contains("<msubsup><mo>\u{222b}</mo>"));
    }

    #[test]
    fn brackets_beside_a_fraction_keep_their_size() {
        let drawn = to_mathml(&parse("f(x) = \\frac{1}{2} (\\frac{1}{x})"));
        assert!(drawn.contains("<mo stretchy=\"false\">(</mo><mi>x</mi><mo stretchy=\"false\">)"));
        assert!(drawn.contains("<mo>(</mo><mfrac>"));
        assert!(!to_mathml(&parse("f(x)")).contains("stretchy"));
    }

    #[test]
    fn a_function_stands_clear_of_what_it_applies_to() {
        assert_eq!(
            to_mathml(&parse("2\\sin x")),
            "<mrow><mn>2</mn><mo rspace=\"0.17em\">\u{2062}</mo><mi>sin</mi><mo rspace=\"0.17em\">\u{2061}</mo><mi>x</mi></mrow>"
        );
    }

    #[test]
    fn plain_text_keeps_the_grouping() {
        let plain = |source: &str| to_plain(&parse(source));
        assert_eq!(plain("x = \\frac{a+b}{2}"), "x = (a + b)/2");
        assert_eq!(plain("\\frac{-b}{2a}"), "(\u{2212}b)/(2a)");
        assert_eq!(plain("a - b = -c"), "a \u{2212} b = \u{2212}c");
        assert_eq!(
            plain("\\sum_{i=1}^{n} i \\frac{R_2}{n}"),
            "\u{2211}_(i = 1)^n i R_2/n"
        );
        assert_eq!(plain("E = mc^2"), "E = mc^2");
        assert_eq!(
            plain("\\sqrt{x+1} - \\sqrt[3]{y}"),
            "\u{221a}(x + 1) \u{2212} 3\u{221a}y"
        );
        assert_eq!(plain("V_{out}(t) = a (b + c)"), "V_out(t) = a(b + c)");
        assert_eq!(plain("\\sin x + \\bar{y}"), "sin x + y\u{304}");
        assert_eq!(
            plain("\\begin{matrix}1 & 0 \\\\ 0 & 1\\end{matrix}"),
            "[1, 0; 0, 1]"
        );
    }

    #[test]
    fn unfinished_structures_never_lose_text() {
        for source in [
            "\\begin{matrix} a & b",
            "\\text{open",
            "\\sqrt[3",
            "\\begin{cases} a \\end{cases}",
        ] {
            assert!(
                to_plain(&parse(source))
                    .chars()
                    .any(|c| c.is_alphanumeric()),
                "{source}"
            );
        }
    }

    #[test]
    fn the_navigator_walks_siblings_and_steps_into_structure() {
        let node = parse("V_{out} = \\frac{R_2}{R_1 + R_2} V_{in}");
        let mut nav = Navigator::new(&node);
        let first = nav.position();
        assert_eq!(
            (first.role, first.index, first.of, first.depth),
            ("subscript", 1, 4, 1)
        );
        assert_eq!(first.speech, "V out");
        assert_eq!(nav.move_next().speech, "equals");
        let fraction = nav.move_next();
        assert_eq!(fraction.role, "fraction");
        assert_eq!(
            fraction.speech,
            "the fraction R 2 over R 1 plus R 2 end fraction"
        );
        assert_eq!(nav.enter().speech, "R 2");
        assert_eq!(nav.move_next().speech, "R 1 plus R 2");
        assert_eq!(
            nav.move_next().speech,
            "R 1 plus R 2",
            "stays on the last sibling"
        );
        assert_eq!(nav.leave().role, "fraction");
        assert_eq!(nav.move_next().speech, "V in");
        assert_eq!(nav.move_previous().role, "fraction");
        assert_eq!(
            nav.whole(),
            "V out equals the fraction R 2 over R 1 plus R 2 end fraction V in"
        );
    }

    /// Every stop that the keyboard can reach, by walking along each level and into each part.
    fn every_stop(source: &str, path: &[usize], out: &mut Vec<Step>) {
        let mut here = step(source, path, None);
        loop {
            out.push(here.clone());
            if here.position.has_parts {
                let inside = step(source, &here.path, Some(Move::Enter));
                assert_eq!(
                    step(source, &inside.path, Some(Move::Leave)).path,
                    here.path
                );
                every_stop(source, &inside.path, out);
            }
            let next = step(source, &here.path, Some(Move::Next));
            if next.path == here.path {
                return;
            }
            here = next;
        }
    }

    fn leaves(node: &Node) -> usize {
        match node {
            Node::Space => 0,
            Node::Row(items) if items.is_empty() => 0,
            node if node.children().is_empty() => 1,
            node => node.children().into_iter().map(leaves).sum(),
        }
    }

    #[test]
    fn every_part_of_an_equation_can_be_reached_and_heard() {
        for source in [
            "V = IR",
            "\\frac{1}{2\\pi\\sqrt{LC}}",
            "\\sum_{n=0}^{\\infty} \\frac{x^{n}}{n!}",
            "\\begin{matrix} a & b \\\\ c & d + 1 \\end{matrix}",
            "\\sqrt[3]{x^2 + 1} \\le \\bar{y}",
            "v_{1}^{2} = \\left( a + b \\right)",
        ] {
            let mut stops = Vec::new();
            every_stop(source, &[], &mut stops);
            let heard = stops.iter().filter(|s| !s.position.has_parts).count();
            assert_eq!(
                heard,
                leaves(&without_lone_groups(parse(source))),
                "{source}"
            );
            for stop in &stops {
                assert!(!stop.position.speech.trim().is_empty(), "{source} {stop:?}");
                assert_eq!(stop.marked.matches("zc-part").count(), 1, "{source}");
                assert_eq!(
                    stop.marked
                        .replace("<mrow class=\"zc-part\">", "")
                        .matches("<m")
                        .count(),
                    stops[0]
                        .marked
                        .replace("<mrow class=\"zc-part\">", "")
                        .matches("<m")
                        .count(),
                    "marking a part changes nothing else"
                );
            }
        }
    }

    #[test]
    fn a_part_says_what_it_is_to_the_one_around_it() {
        let top = step("\\frac{a}{b}", &[], Some(Move::Enter));
        assert_eq!(top.position.place, Some("numerator"));
        assert_eq!((top.position.speech.as_str(), top.position.of), ("a", 2));
        assert!(
            !top.position.has_parts,
            "braces around one letter are not a step"
        );
        let below = step("\\frac{a}{b}", &top.path, Some(Move::Next));
        assert_eq!(below.position.place, Some("denominator"));
        assert_eq!(below.whole, "a over b");
        assert_eq!(
            step("\\frac{a}{b}", &[9, 9], None).path,
            [0],
            "a path from another equation starts again"
        );
    }

    #[test]
    fn a_source_written_to_nest_without_end_is_still_read() {
        for source in [
            "\\sqrt{".repeat(50_000) + "x",
            "\\sqrt".repeat(50_000) + "x",
            "{".repeat(50_000) + "x",
            "a^".repeat(50_000) + "x",
            "\\begin{matrix}".repeat(50_000) + "x",
        ] {
            let node = parse(&source);
            assert!(to_plain(&node).contains('x'));
            assert!(!to_mathml(&node).is_empty());
            assert!(!speech::speak_node(&node).is_empty());
        }
    }

    #[test]
    fn parts_tell_a_lost_fraction_from_a_kept_one() {
        let way = |source| {
            parts(source)
                .into_iter()
                .map(|(way, sign)| format!("{}:{sign}", way.join(" ")))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            way("\\frac{a}{b^2}"),
            ["numerator:a", "denominator:b", "denominator superscript:2"]
        );
        assert_eq!(way("a / b"), [":a", ":/", ":b"]);
        assert_eq!(
            way("\\begin{matrix} a & b \\\\ c \\end{matrix}"),
            ["row 1 column 1:a", "row 1 column 2:b", "row 2 column 1:c"]
        );
    }
}
