//! Equations on web pages and in books, read from their MathML.
//!
//! Word, PowerPoint and OpenDocument equations arrive the same way, since their readers write
//! MathML. Every source ends up as the one equation tree in [`crate::maths`], so an equation reads,
//! exports and is spoken the same wherever it came from.

use super::html::{NodeKind, Tree};
use crate::maths::{Node, lone_star, subscript_name, symbol};

/// The name of an element without the prefix books and Office files put in front of it.
fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

/// Whether an element holds an equation.
pub(super) fn is_equation(name: &str) -> bool {
    local(name) == "math"
}

/// Whether an equation stands on a line of its own.
pub(super) fn is_display(tree: &Tree, id: usize) -> bool {
    tree.attr(id, "display") == Some("block") || tree.attr(id, "mode") == Some("display")
}

/// The equation in a `math` element. Nothing when it holds none.
pub(super) fn equation(tree: &Tree, id: usize) -> Option<Node> {
    match row(tree, id) {
        Node::Row(items) if items.is_empty() => None,
        Node::Row(items) => Some(Node::Row(items)),
        node => Some(Node::Row(vec![node])),
    }
}

fn op(symbol: &str) -> Node {
    Node::Operator(symbol.into())
}

/// Puts a part into a row. MathML groups freely, so a group inside a row adds nothing.
fn add(items: &mut Vec<Node>, node: Node) {
    match node {
        Node::Row(inner) => items.extend(inner),
        node => items.push(node),
    }
}

/// Everything in an element, side by side. One part alone needs no row.
fn row(tree: &Tree, id: usize) -> Node {
    let mut nodes: Vec<Node> = Vec::new();
    let mut after_upright = false;
    for &child in &tree.nodes[id].children {
        let node = read(tree, child);
        // upright letters in a row spell a name, such as a unit. Slanted ones are separate
        let upright = tree.attr(child, "mathvariant") == Some("normal")
            && matches!(&node, Node::Identifier(i) if i.is_ascii());
        if upright
            && after_upright
            && let (Some(Node::Identifier(name)), Node::Identifier(more)) =
                (nodes.last_mut(), &node)
        {
            name.push_str(more);
        } else {
            nodes.push(node);
        }
        after_upright = upright;
    }
    gather(nodes)
}

/// Puts numbers back together. Word splits one where its look or its editing history changes, so
/// `0.15` can arrive as `0`, `.` and `15`.
fn whole_numbers(items: Vec<Node>) -> Vec<Node> {
    let mut out: Vec<Node> = Vec::new();
    for item in items {
        if item == Node::Space && out.last() == Some(&Node::Space) {
            continue;
        }
        if let Node::Number(more) = &item {
            let point = matches!(out.last(), Some(Node::Operator(o)) if o == ".");
            let before = out.len().checked_sub(1 + usize::from(point));
            if let Some(Node::Number(number)) = before.and_then(|at| out.get_mut(at))
                && !(number.contains('.') && (point || more.contains('.')))
            {
                if point {
                    number.push('.');
                }
                number.push_str(more);
                if point {
                    out.pop();
                }
                continue;
            }
        }
        out.push(item);
    }
    out
}

fn gather(nodes: impl IntoIterator<Item = Node>) -> Node {
    let mut items = Vec::new();
    for node in nodes {
        add(&mut items, node);
    }
    let mut items = whole_numbers(items);
    while items.last() == Some(&Node::Space) {
        items.pop();
    }
    if items.first() == Some(&Node::Space) {
        items.remove(0);
    }
    if items.len() == 1 {
        items.remove(0)
    } else {
        Node::Row(items)
    }
}

fn text(tree: &Tree, id: usize, out: &mut String) {
    match &tree.nodes[id].kind {
        NodeKind::Text(t) => out.push_str(t),
        NodeKind::Element { .. } => {
            for &child in &tree.nodes[id].children {
                text(tree, child, out);
            }
        }
    }
}

fn read(tree: &Tree, id: usize) -> Node {
    if let NodeKind::Text(t) = &tree.nodes[id].kind {
        return symbol(t);
    }
    let empty = || Node::Row(Vec::new());
    let parts: Vec<usize> = tree.nodes[id]
        .children
        .iter()
        .copied()
        .filter(|&child| !tree.name(child).is_empty())
        .collect();
    // a missing part is an empty one, so the rest of a damaged equation is still read
    let part = |at: usize| parts.get(at).map_or_else(empty, |&child| read(tree, child));
    let boxed = |at: usize| Box::new(part(at));
    let sub = |at: usize| Box::new(lone_star(subscript_name(part(at))));
    let sup = |at: usize| Box::new(lone_star(part(at)));
    match local(tree.name(id)) {
        "mi" | "mn" | "mo" => {
            let mut value = String::new();
            text(tree, id, &mut value);
            symbol(&value)
        }
        "mtext" | "ms" => {
            let mut value = String::new();
            text(tree, id, &mut value);
            match super::collapse_spaces(&value) {
                value if value.is_empty() => Node::Space,
                value => Node::Text(value),
            }
        }
        "mspace" => Node::Space,
        // the source in another notation beside the equation. The others hold space for something unseen
        "annotation" | "annotation-xml" | "mphantom" | "none" | "mprescripts" => empty(),
        // only the first of several alternatives is on the page
        "maction" => part(0),
        "mfrac" => {
            let bare = tree.attr(id, "linethickness").is_some_and(|t| {
                t.trim().starts_with('0') && !t.contains(|c| ('1'..='9').contains(&c))
            });
            if bare {
                // a binomial: two rows with no line between them
                Node::Matrix(vec![vec![part(0)], vec![part(1)]])
            } else {
                Node::Frac {
                    numerator: boxed(0),
                    denominator: boxed(1),
                }
            }
        }
        "msqrt" => Node::Sqrt(Box::new(row(tree, id))),
        "mroot" => Node::Root {
            degree: boxed(1),
            radicand: boxed(0),
        },
        "msub" => Node::Sub {
            base: boxed(0),
            sub: sub(1),
        },
        "msup" => match part(0) {
            // Word writes a letter with both scripts as a power of a subscript
            Node::Sub { base, sub } => Node::SubSup {
                base,
                sub,
                sup: sup(1),
            },
            base => Node::Sup {
                base: Box::new(base),
                sup: sup(1),
            },
        },
        "msubsup" => Node::SubSup {
            base: boxed(0),
            sub: sub(1),
            sup: sup(2),
        },
        "munder" => Node::under(part(0), part(1)),
        "mover" => Node::over(part(0), part(1)),
        "munderover" => {
            let base = part(0);
            if base.takes_bounds() {
                Node::SubSup {
                    base: Box::new(base),
                    sub: sub(1),
                    sup: sup(2),
                }
            } else {
                Node::over(Node::under(base, part(1)), part(2))
            }
        }
        "mmultiscripts" => {
            let after = parts
                .iter()
                .position(|&p| local(tree.name(p)) == "mprescripts")
                .unwrap_or(parts.len());
            let scripts = |mut base: Node, from: usize, to: usize| {
                for at in (from..to).step_by(2) {
                    let sup = if at + 1 < to { part(at + 1) } else { empty() };
                    base = with_scripts(base, part(at), sup);
                }
                base
            };
            // scripts in front hang off nothing, as in LaTeX
            let front = if after < parts.len() {
                scripts(empty(), after + 1, parts.len())
            } else {
                empty()
            };
            gather([front, scripts(part(0), 1, after)])
        }
        "mfenced" => {
            let open = tree.attr(id, "open").unwrap_or("(");
            let close = tree.attr(id, "close").unwrap_or(")");
            let between = tree.attr(id, "separators").unwrap_or(",");
            let between: Vec<char> = between.chars().filter(|c| !c.is_whitespace()).collect();
            let mut items = vec![symbol(open)];
            for at in 0..parts.len() {
                if at > 0
                    && let Some(mark) = between.get(at - 1).or(between.last())
                {
                    items.push(op(&mark.to_string()));
                }
                items.push(part(at));
            }
            items.push(symbol(close));
            gather(items)
        }
        "mtable" => table(tree, id, &parts),
        _ => row(tree, id),
    }
}

fn with_scripts(base: Node, sub: Node, sup: Node) -> Node {
    let missing = |n: &Node| matches!(n, Node::Row(items) if items.is_empty());
    let base = Box::new(base);
    match (missing(&sub), missing(&sup)) {
        (true, true) => *base,
        (false, true) => Node::Sub {
            base,
            sub: Box::new(sub),
        },
        (true, false) => Node::Sup {
            base,
            sup: Box::new(sup),
        },
        (false, false) => Node::SubSup {
            base,
            sub: Box::new(sub),
            sup: Box::new(sup),
        },
    }
}

fn table(tree: &Tree, id: usize, rows: &[usize]) -> Node {
    // equations lined up at their equals signs use columns only for the look, so each line is read
    // as one equation rather than as the cells of a matrix
    let aligned = tree.attr(id, "columnalign").is_some_and(|columns| {
        let mut columns = columns.split_whitespace();
        columns.next() == Some("right") && columns.next() == Some("left")
    });
    let mut out: Vec<Vec<Node>> = Vec::new();
    for &line in rows {
        let name = local(tree.name(line));
        if !matches!(name, "mtr" | "mlabeledtr") {
            continue;
        }
        let cells = tree.nodes[line]
            .children
            .iter()
            .copied()
            .filter(|&cell| local(tree.name(cell)) == "mtd")
            // the first cell of a labelled row is the equation's number
            .skip(usize::from(name == "mlabeledtr"))
            .map(|cell| row(tree, cell));
        out.push(if aligned {
            vec![gather(cells)]
        } else {
            cells.collect()
        });
    }
    match out.as_mut_slice() {
        [] => row(tree, id),
        [only] if only.len() == 1 => only.remove(0),
        _ => Node::Matrix(out),
    }
}
