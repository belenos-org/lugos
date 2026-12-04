// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
//! The pure layer: cases, reports, statistics and the score functions of the built-in scorers.

pub(crate) mod agreement;
pub(crate) mod cases;
pub(crate) mod comparison;
pub(crate) mod dataset;
pub(crate) mod feedback;
pub(crate) mod json;
pub(crate) mod markdown;
pub(crate) mod passages;
pub(crate) mod report;
pub(crate) mod score;
pub(crate) mod scorers;
pub(crate) mod stats;
pub(crate) mod thresholds;
pub(crate) mod trajectory;

#[cfg(test)]
mod tests;
