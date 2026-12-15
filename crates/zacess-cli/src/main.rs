use std::{path::PathBuf, process::ExitCode};
use zacess_core::import::pdf::check::{Report, check_pdf};

const USAGE: &str = "Use zacess check file.pdf [--json]";

fn run(args: &[std::ffi::OsString], json: bool) -> Result<ExitCode, String> {
    let Some((cmd, rest)) = args.split_first() else {
        return Err(USAGE.into());
    };
    let mut paths = rest.iter().filter(|a| *a != "--json");
    let path = PathBuf::from(paths.next().ok_or(USAGE)?);
    if cmd != "check" || paths.next().is_some() || rest.len() > 2 {
        return Err(USAGE.into());
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
    {
        return Err("Choose a PDF file. Export other documents to PDF first.".into());
    }
    let bytes = std::fs::read(path)
        .map_err(|e| format!("Cannot open this file ({e}). Check the path and permissions."))?;
    let report = check_pdf(&bytes).map_err(|e| {
        format!("Cannot check this PDF ({e}). Try an unlocked copy or export it again.")
    })?;
    if json {
        println!(
            "{}",
            serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
        );
    } else {
        print_report(&report);
    }
    Ok(if report.checks.iter().any(|c| c.status != "pass") {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    })
}

fn print_report(report: &Report) {
    println!("PDF accessibility checks. Confirm reading order with a screen reader.");
    let mut fixes = Vec::new();
    for item in &report.checks {
        let label = match item.rule {
            "tags" => "Tags",
            "title" => "Title",
            "language" => "Language",
            "text-layer" => "Text layer",
            "headings" => "Headings",
            "reading-order" => "Reading order",
            name => name,
        };
        let place = item
            .page
            .map_or_else(|| "Document".into(), |n| format!("Page {n}"));
        println!("{place} | {label} | {}. {}", item.status, item.message);
        if let Some(fix) = item.fix
            && !fixes.contains(&fix)
        {
            fixes.push(fix);
            println!("  {fix}");
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.len() == 1 && args[0] == "--help" {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    let json = args.iter().any(|a| a == "--json");
    run(&args, json).unwrap_or_else(|message| {
        if json {
            println!("{}", serde_json::json!({"error":message}));
        } else {
            eprintln!(
                "{}",
                message
                    .chars()
                    .filter(|c| !c.is_control())
                    .collect::<String>()
            );
        }
        ExitCode::from(2)
    })
}
