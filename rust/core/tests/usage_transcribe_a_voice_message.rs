// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! Ports: packages/core/test/usage/transcribe-a-voice-message.test.ts
//!
//! Task: answer a voice message: a `TranscriptionPort` adapter turns the audio into text, which the
//! application passes to the agent as the user's input. The adapter is written here; a real one
//! calls a speech-to-text service the application chose. The core only declares this port and
//! never calls it: the test shows the types an adapter implements and how the application feeds
//! its output to a run.

mod support;

use futures::FutureExt;
use futures::executor::block_on;
use futures::future::{self, BoxFuture};
use lugos_core::{
    AgentOptions, BoxError, Budget, RunOptions, TranscriptionPort, TranscriptionRequest,
    TranscriptionResponse, TranscriptionSegment, define_agent,
};
use serde_json::json;
use std::sync::Arc;
use support::{ScriptedModel, text_turn};

/// A transcription adapter that recognises one recording, as a scripted test double.
struct ScriptedTranscriber(Vec<TranscriptionSegment>);

impl TranscriptionPort for ScriptedTranscriber {
    fn id(&self) -> &str {
        "test:speech"
    }

    fn transcribe(
        &self,
        _request: TranscriptionRequest,
    ) -> BoxFuture<'_, Result<TranscriptionResponse, BoxError>> {
        let text: Vec<&str> = self.0.iter().map(|segment| segment.text.as_str()).collect();
        let response = TranscriptionResponse {
            text: text.join(" "),
            segments: self.0.clone(),
            language: Some("en".to_owned()),
        };
        future::ready(Ok(response)).boxed()
    }
}

fn segment(start: f64, end: f64, text: &str) -> TranscriptionSegment {
    TranscriptionSegment { start, end, text: text.to_owned() }
}

/// given a voice message and a transcription adapter, when the application transcribes it and
/// runs the agent on the text, then the model receives the transcript as user input
#[test]
fn the_model_receives_the_transcript_as_user_input() {
    let port = ScriptedTranscriber(vec![
        segment(0.0, 1.4, "Where is"),
        segment(1.4, 2.9, "my order A-1001?"),
    ]);
    let model = Arc::new(ScriptedModel::new(vec![text_turn(&["It ships Thursday."], 12, 4)]));
    let mut options = AgentOptions::<()>::default();
    options.name = "voice".to_owned();
    let agent = define_agent(model.clone(), Budget::new(1), options).expect("a valid agent");
    let mut request = TranscriptionRequest::default();
    request.audio = vec![0x52, 0x49, 0x46, 0x46]; // the first bytes of a WAV file
    request.media_type = "audio/wav".to_owned();
    request.language = Some("en".to_owned());

    let transcript = block_on(port.transcribe(request)).expect("transcribed");
    let result =
        block_on(agent.run(transcript.text, RunOptions::default()).expect("starts").result());

    assert_eq!(
        serde_json::to_value(&model.sent()[0].messages).expect("JSON"),
        json!([{ "role": "user", "content": [{ "type": "text", "text": "Where is my order A-1001?" }] }])
    );
    assert_eq!(result.output, Some(json!("It ships Thursday.")));
}
