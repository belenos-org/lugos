// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Renders a golden-set report as Markdown (ADR 0007, section 5). The output depends only on the
//! report's values: scorers sorted by name, cases in the report's order, no time, no environment.

use super::json::to_fixed;
use super::report::{GoldenSetReport, by_name};
use super::score::ScoreResult;

/// Whether `character` is white space for ECMAScript (`\s`, `trim`): its white space and line
/// terminators, which differ from Unicode's `White_Space` by U+FEFF (in) and U+0085 (out).
pub(crate) fn is_space(character: char) -> bool {
    matches!(
        character,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

/// Whether `line` holds only white space, as `line.trim() === ''`.
pub(crate) fn is_blank(line: &str) -> bool {
    line.chars().all(is_space)
}

/// A table cell: backslashes doubled, pipes escaped, and each run of white space holding a line
/// break folded to one space, so a value cannot break the table.
pub(crate) fn cell(text: &str) -> String {
    let escaped = text.replace('\\', "\\\\").replace('|', "\\|");
    let mut out = String::with_capacity(escaped.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.contains(['\r', '\n']) {
            out.push(' ');
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for character in escaped.chars() {
        if is_space(character) {
            run.push(character);
        } else {
            flush(&mut run, &mut out);
            out.push(character);
        }
    }
    flush(&mut run, &mut out);
    out
}

fn row(cells: &[String]) -> String {
    format!("| {} |", cells.join(" | "))
}

fn score(result: Option<&ScoreResult>) -> String {
    result.and_then(ScoreResult::score).map_or_else(|| "not scored".to_owned(), |s| to_fixed(s, 3))
}

/// Renders `report` as Markdown: the case count, one row per scorer with its mean (three decimals,
/// `no scored case` when none), scored and not-scored counts, then one row per case, then, when
/// the report has summaries, one row per summary scorer.
#[must_use]
pub fn format_report(report: &GoldenSetReport) -> String {
    let scorers = by_name(&report.scorers);
    let names: Vec<&String> = scorers.iter().map(|(name, _)| *name).collect();
    let text = |cells: &[&str]| cells.iter().map(|each| (*each).to_owned()).collect::<Vec<_>>();
    let mut lines = vec![
        "# Golden-set report".to_owned(),
        String::new(),
        format!("Cases: {}", report.cases),
        String::new(),
        "## Scorers".to_owned(),
        String::new(),
        row(&text(&["Scorer", "Mean", "Scored", "Not scored"])),
        row(&text(&["---", "---:", "---:", "---:"])),
    ];
    for (name, summary) in &scorers {
        let mean = summary.mean.map_or_else(|| "no scored case".to_owned(), |m| to_fixed(m, 3));
        let counts = [summary.scored.to_string(), summary.not_scored.to_string()];
        lines.push(row(&[cell(name), mean, counts[0].clone(), counts[1].clone()]));
    }
    lines.extend([String::new(), "## Cases".to_owned(), String::new()]);
    let header = std::iter::once("Case".to_owned()).chain(names.iter().map(|name| cell(name)));
    lines.push(row(&header.collect::<Vec<_>>()));
    let rule = std::iter::once("---".to_owned()).chain(names.iter().map(|_| "---:".to_owned()));
    lines.push(row(&rule.collect::<Vec<_>>()));
    for result in &report.results {
        let scores = names.iter().map(|name| score(result.scores.get(*name)));
        lines.push(row(&std::iter::once(cell(&result.case_id)).chain(scores).collect::<Vec<_>>()));
    }
    if let Some(summaries) = &report.summaries {
        lines.extend([String::new(), "## Summaries".to_owned(), String::new()]);
        lines.push(row(&text(&["Summary", "Score"])));
        lines.push(row(&text(&["---", "---:"])));
        for (name, result) in by_name(summaries) {
            lines.push(row(&[cell(name), score(Some(result))]));
        }
    }
    lines.push(String::new());
    lines.join("\n")
}
