// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: none
//!
//! The run records of the data corpus, read by the current Rust (ADR 0023, Q5). Each published
//! release wrote, under `conformance/corpus/<release>/runs/<case>/`, the record its run store
//! held after the case's writing part (`scripts/corpus-write.ts`). Rust loads each into its test
//! stores and resumes it with the case's `resume.json`, as a second process would: the events,
//! record and conversation must equal the case's fixtures, as for a record written today. The
//! `interop` stage runs this file (`scripts/interop-corpus.ts rust`).

mod support;

use lugos_core::RunRecord;
use lugos_testing::canonical;
use serde_json::Value;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use support::runs;

/// The releases whose records the corpus keeps, as `scripts/lib/corpus.ts` names them.
const RELEASES: [&str; 3] = ["python-0.1.0", "rust-0.1.1", "typescript-0.9.0"];

/// `conformance/corpus/` of the repository.
fn corpus() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../conformance/corpus")
}

/// The folders under `folder`, sorted.
fn folders(folder: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = std::fs::read_dir(folder)
        .expect("the folder is readable")
        .map(|entry| entry.expect("an entry").path())
        .filter(|path| path.is_dir())
        .collect();
    found.sort();
    found
}

/// `path` as the problems name it: from the repository root.
fn name_of(path: &Path, corpus: &Path) -> String {
    let root = corpus.parent().and_then(Path::parent).expect("the corpus is two folders deep");
    path.strip_prefix(root).expect("under the root").to_string_lossy().replace('\\', "/")
}

/// The text of a panic, which the test support raises when it cannot go on.
fn reason(panic: &(dyn std::any::Any + Send)) -> String {
    panic
        .downcast_ref::<String>()
        .cloned()
        .or_else(|| panic.downcast_ref::<&str>().map(|text| (*text).to_owned()))
        .unwrap_or_else(|| "a panic".to_owned())
}

/// The problems of one record of the corpus, resumed against its case's fixture.
fn record_problems(folder: &Path, corpus: &Path) -> Vec<String> {
    let case_name = folder.file_name().expect("a case folder").to_string_lossy().into_owned();
    let Some(case) = runs::cases().into_iter().find(|case| case.name == case_name) else {
        return vec![format!(
            "{}: no such case in conformance/fixtures/runs",
            name_of(folder, corpus)
        )];
    };
    let name = name_of(&folder.join("record.json"), corpus);
    let text = std::fs::read_to_string(folder.join("record.json")).unwrap_or_default();
    let record: RunRecord = match serde_json::from_str(&text) {
        Ok(record) => record,
        Err(error) => return vec![format!("{name}: Rust could not read it ({error})")],
    };
    let conversation = case.optional_file("conversation.json").map(|_| {
        let text = std::fs::read_to_string(folder.join("conversation.json")).unwrap_or_default();
        serde_json::from_str::<Value>(&text).unwrap_or(Value::Null)
    });
    let resumed = match catch_unwind(AssertUnwindSafe(|| {
        runs::resume_record(&case.setup, record, conversation)
    })) {
        Ok(resumed) => resumed,
        Err(panic) => {
            return vec![format!("{name}: Rust could not resume it ({})", reason(&*panic))];
        }
    };
    let mut problems = Vec::new();
    let lines: String = resumed.lines.iter().flat_map(|line| [line.as_str(), "\n"]).collect();
    if lines != case.file("expected.jsonl") {
        problems.push(format!("{name}: resumed by Rust, its events differ from expected.jsonl"));
    }
    let record = serde_json::to_value(&resumed.record).expect("a record has a JSON form");
    if format!("{}\n", canonical(&record)) != case.file("final-record.json") {
        problems
            .push(format!("{name}: resumed by Rust, its record differs from final-record.json"));
    }
    if resumed.conversation.as_ref().map(|value| format!("{}\n", canonical(value)))
        != case.optional_file("final-conversation.json")
    {
        problems.push(format!(
            "{name}: resumed by Rust, its conversation differs from final-conversation.json"
        ));
    }
    problems
}

/// The problems of every record of `corpus`, and the records read without one.
fn corpus_problems(corpus: &Path) -> (Vec<String>, Vec<String>) {
    let mut problems = Vec::new();
    let mut read = Vec::new();
    for release in folders(corpus) {
        for folder in folders(&release.join("runs")) {
            let found = record_problems(&folder, corpus);
            if found.is_empty() {
                read.push(name_of(&folder.join("record.json"), corpus));
            }
            problems.extend(found);
        }
    }
    (problems, read)
}

/// Copies the folder `from` to `to`, recursively.
fn copy_folder(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("the folder can be created");
    for entry in std::fs::read_dir(from).expect("the folder is readable") {
        let path = entry.expect("an entry").path();
        let target = to.join(path.file_name().expect("a name"));
        if path.is_dir() {
            copy_folder(&path, &target);
        } else {
            std::fs::copy(&path, &target).expect("the file can be copied");
        }
    }
}

/// Given the run records each published release wrote under conformance/corpus/, when Rust
/// resumes each with its case's resume.json, then the events, record and conversation equal the
/// case's fixtures, for every release
#[test]
fn resumes_every_record_of_the_corpus() {
    let (problems, read) = corpus_problems(&corpus());
    assert_eq!(problems, [""; 0]);
    for release in RELEASES {
        let name = format!("conformance/corpus/{release}/runs/approval-approved/record.json");
        assert!(read.contains(&name), "{name} was not read");
    }
}

/// Given a copy of the corpus where one record holds a state of version 2, when Rust resumes it,
/// then the problem names that record
#[test]
fn names_a_record_it_cannot_read() {
    let root = std::env::temp_dir().join(format!("lugos-corpus-runs-{}", std::process::id()));
    let planted = root.join("conformance/corpus");
    copy_folder(&corpus(), &planted);
    let path = planted.join("typescript-0.9.0/runs/approval-edited/record.json");
    let text = std::fs::read_to_string(&path).expect("the record is readable");
    let mut record: Value = serde_json::from_str(&text).expect("the record is JSON");
    record["state"]["version"] = Value::from(2);
    std::fs::write(&path, record.to_string()).expect("the record is written");
    let (problems, _) = corpus_problems(&planted);
    std::fs::remove_dir_all(&root).expect("the copy is removed");
    assert_eq!(problems.len(), 1, "{problems:?}");
    let name = "conformance/corpus/typescript-0.9.0/runs/approval-edited/record.json: ";
    assert!(problems[0].starts_with(name), "{}", problems[0]);
}
