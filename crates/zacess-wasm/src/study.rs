use crate::{Result, read_document, text_error};
use serde::{Deserialize, Serialize};
use serde_json::json;
use zacess_core::library::ItemId;
use zacess_core::model::{BlockId, Document};
use zacess_core::study::{
    AnkiOptions, Deck, Goal, Measure, Period, Plan, Rating, RevisionPath, Session,
};

#[derive(Deserialize, Serialize)]
struct Study {
    deck: Deck,
    plan: Plan,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Action {
    View,
    Add {
        front: String,
        back: String,
        block: BlockId,
    },
    Edit {
        card: u64,
        front: String,
        back: String,
    },
    Remove {
        card: u64,
    },
    Review {
        card: u64,
        rating: Rating,
    },
    Goal {
        target: u32,
        period: Period,
    },
    Advance,
    Anki,
    Csv,
    Checklist,
}

#[derive(Deserialize)]
struct Request {
    id: String,
    name: String,
    state: Option<Study>,
    now: i64,
    offset: i32,
    action: Action,
}

pub fn study(document: &str, input: &str) -> Result<String> {
    let document = read_document(document)?;
    let Request {
        id,
        name,
        state,
        now,
        offset,
        action,
    } = serde_json::from_str(input).map_err(text_error)?;
    let document_id = ItemId(id);
    let Study { mut deck, mut plan } = state.unwrap_or_else(|| Study {
        deck: Deck::new(&name),
        plan: Plan::default(),
    });
    plan.utc_offset_minutes = offset;
    if deck.cards.iter().any(|card| {
        card.id > 9_007_199_254_740_990
            || card.place.as_ref().is_none_or(|place| {
                place.document != document_id
                    || place.block.is_none_or(|id| document.block(id).is_none())
            })
    }) {
        return Err("source".into());
    }
    let mut path = RevisionPath::from_document(document_id.clone(), &document, &deck);
    if let Some(saved) = plan.paths.first() {
        path.position = saved.position.min(path.steps.len());
    }
    match action {
        Action::View => {}
        Action::Add { front, back, block } => {
            if front.trim().is_empty() || back.trim().is_empty() {
                return Err("empty".into());
            }
            deck.add_card_from(
                document_id.clone(),
                &document,
                block,
                front.trim(),
                back.trim(),
                now,
            )
            .map_err(text_error)?;
            path = rebuild(path, document_id, &document, &deck);
        }
        Action::Edit { card, front, back } => {
            if front.trim().is_empty() || back.trim().is_empty() {
                return Err("empty".into());
            }
            deck.edit_card(card, front.trim(), back.trim())
                .map_err(text_error)?;
        }
        Action::Remove { card } => {
            deck.remove_card(card).map_err(text_error)?;
            path = rebuild(path, document_id, &document, &deck);
        }
        Action::Review { card, rating } => {
            if !deck.due(now).iter().any(|c| c.id == card) {
                return Err("due".into());
            }
            let mut session = Session::start(document_id, now);
            deck.review_in(card, rating, now, &mut session)
                .map_err(text_error)?;
            session.end(now);
            plan.sessions.push(session);
        }
        Action::Goal { target, period } => {
            if target == 0 {
                return Err("target".into());
            }
            plan.goals = vec![Goal {
                measure: Measure::Cards,
                target,
                period,
            }];
        }
        Action::Advance => {
            path.complete_step().map_err(text_error)?;
        }
        Action::Anki => {
            return Ok(deck.to_anki_text_with(&AnkiOptions {
                deck: Some(deck.name.clone()),
                html: true,
            }));
        }
        Action::Csv => return Ok(deck.to_notion_csv(now)),
        Action::Checklist => return Ok(path.to_notion_markdown(&deck)),
    }
    plan.paths = vec![path];
    let progress = plan.progress(now);
    let ready: Vec<_> = deck.due(now).iter().map(|card| card.id).collect();
    let reminder = plan.reminder(&deck, now);
    // the words come from the document and not from the page, so an equation in a passage is text
    let passages: Vec<_> = document
        .blocks
        .iter()
        .map(|block| (block.id, block.text()))
        .filter(|(_, text)| !text.trim().is_empty())
        .map(|(id, text)| json!({"id": id, "text": text}))
        .collect();
    Ok(json!({
        "state": {"deck": deck, "plan": plan},
        "ready": ready,
        "progress": progress,
        "reminder": reminder,
        "passages": passages,
    })
    .to_string())
}

/// The path for the deck as it is now, keeping the steps at the front that were already done. A
/// review step that gains a card is a new step, so the path goes back to it.
fn rebuild(
    path: RevisionPath,
    document_id: ItemId,
    document: &Document,
    deck: &Deck,
) -> RevisionPath {
    let mut revised = RevisionPath::from_document(document_id, document, deck);
    let done = &path.steps[..path.position.min(path.steps.len())];
    revised.position = revised
        .steps
        .iter()
        .take_while(|step| done.contains(step))
        .count();
    revised
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// Runs the actions in order on a short document, each on the state the last one left.
    fn run(actions: &[Value]) -> Value {
        let doc =
            crate::document_from_text("# One\n\nFirst.\n\n# Two\n\nSecond.", "test.txt").unwrap();
        let mut state = Value::Null;
        let mut out = Value::Null;
        for action in actions {
            let input =
                json!({"id":"a","name":"Notes","offset":0,"now":40,"state":state,"action":action});
            out = serde_json::from_str(&study(&doc, &input.to_string()).unwrap()).unwrap();
            state = out["state"].clone();
        }
        out
    }

    fn add(block: u32) -> Value {
        json!({"kind":"add","front":"what","back":"notes","block":block})
    }

    #[test]
    fn a_review_moves_the_goal_and_survives_a_round_trip() {
        let result = run(&[
            add(2),
            json!({"kind":"goal","target":1,"period":"day"}),
            json!({"kind":"review","card":1,"rating":"good"}),
            json!({"kind":"view"}),
        ]);
        assert_eq!(result["progress"][0]["done"], 1);
        assert_eq!(result["ready"], json!([]));
        assert_eq!(result["passages"][1], json!({"id":2,"text":"First."}));
    }

    #[test]
    fn a_card_can_be_put_right_or_removed_without_losing_the_path() {
        let advance = json!({"kind":"advance"});
        // read, review, then read the second section
        let steps = [add(2), advance.clone(), advance.clone(), advance];
        let edited = run(&[
            &steps[..],
            &[json!({"kind":"edit","card":1,"front":" why ","back":"because"})],
        ]
        .concat());
        assert_eq!(edited["state"]["deck"]["cards"][0]["front"], "why");
        assert_eq!(edited["state"]["plan"]["paths"][0]["position"], 3);
        let removed = run(&[&steps[..], &[json!({"kind":"remove","card":1})]].concat());
        assert_eq!(removed["state"]["deck"]["cards"], json!([]));
        assert_eq!(removed["state"]["plan"]["paths"][0]["position"], 2);
        let grown = run(&[&steps[..], &[add(2)]].concat());
        assert_eq!(grown["state"]["plan"]["paths"][0]["position"], 1);
    }
}
