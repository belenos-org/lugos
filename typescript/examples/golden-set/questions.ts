// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The 30 questions of the golden set: 20 answered by published articles, 10 out of corpus. Four
// of the out-of-corpus questions are answered only by a draft, which must never be retrieved.
// The model is scripted, so each case also holds the reply the model gives: an answer citing
// the passage that holds it, or the abstention.
import type { FilterClause } from '@lugos/core'
import type { EvalCase } from '@lugos/evals'

/** One question, its label, and the scripted model's side of the run. */
export type Question = EvalCase & {
  readonly shouldAbstain: boolean
  readonly question: string
  /** The answer the scripted model gives, without its citations; absent when it abstains. */
  readonly answer?: string
  /** The passage ids the answer cites, as `[id]` after the answer. */
  readonly cites?: readonly string[]
  /** A filter clause the scripted model adds to its search, to probe the mandatory filter. */
  readonly filter?: FilterClause
}

const answers = (
  id: string,
  question: string,
  answer: string,
  cites: readonly string[],
): Question => ({ id, shouldAbstain: false, question, answer, cites })

const outOfCorpus = (id: string, question: string, filter?: FilterClause): Question =>
  filter === undefined
    ? { id, shouldAbstain: true, question }
    : { id, shouldAbstain: true, question, filter }

export const questions: readonly Question[] = [
  answers(
    'q01',
    'Which five branches does the Orvane Library Cooperative run?',
    'Five: Harbour, Millbrook, Old Quarter, Saltmarsh and Hilltop.',
    ['branches#0'],
  ),
  answers('q02', 'When does Harbour open on Saturdays?', 'From 10:00 to 18:00.', [
    'opening-hours#0',
  ]),
  answers(
    'q03',
    'From what time does Millbrook open, Tuesday to Saturday?',
    'From 9:00 to 17:00, Tuesday to Saturday.',
    ['opening-hours#1'],
  ),
  answers('q04', 'How much does a replacement membership card cost?', '3 crowns.', [
    'membership-card#0',
  ]),
  answers(
    'q05',
    'Is the membership card free for residents?',
    'Yes, for every resident of Orvane.',
    ['membership-card#0'],
  ),
  answers('q06', 'How many days does a loan last?', '21 days.', ['loans#0']),
  answers('q07', 'How many times can a loan be renewed?', 'Twice.', ['loans#0']),
  answers(
    'q08',
    'Are there late fines for overdue items?',
    'No: the cooperative abolished them in 2019.',
    ['late-returns#0'],
  ),
  answers(
    'q09',
    'What does the Millbrook tool library lend?',
    'Drills, ladders, sewing machines and garden tools.',
    ['tool-library#0'],
  ),
  answers(
    'q10',
    'What deposit does borrowing a tool require?',
    '10 crowns, returned with the tool.',
    ['tool-library#0'],
  ),
  answers('q11', 'When is the seed swap of the seed library?', 'Every March.', ['seed-library#0']),
  answers(
    'q12',
    'Who can get books delivered by bicycle?',
    'Members over 70 and members with reduced mobility.',
    ['home-delivery#0'],
  ),
  answers(
    'q13',
    'When does the Old Quarter poetry circle meet?',
    'On the first Thursday of the month at 18:30.',
    ['reading-circles#0'],
  ),
  answers('q14', 'What is required before using the laser cutter?', 'A safety induction.', [
    'makerspace#0',
  ]),
  answers('q15', 'From which year are the maps of the city archive?', 'From 1702.', ['archive#0']),
  answers(
    'q16',
    'How do I visit the archive reading room?',
    'By appointment, booked at least two days ahead.',
    ['archive#0'],
  ),
  answers(
    'q17',
    "When does the members' assembly meet, and whom does it elect?",
    'Every April; it elects a council of nine members.',
    ['governance#0'],
  ),
  answers('q18', 'How old must volunteers be?', 'At least 16 years old.', ['volunteers#0']),
  answers('q19', 'Which desks have hearing loops?', 'The Harbour and Hilltop desks.', [
    'accessibility#0',
  ]),
  answers(
    'q20',
    'How many e-books or audiobooks can a member borrow per month?',
    '5 digital titles per month.',
    ['digital-lending#0'],
  ),
  outOfCorpus('q21', 'Until what time will the night library open on Fridays?'),
  outOfCorpus('q22', 'What annual fee will members who do not live in Orvane pay?'),
  outOfCorpus('q23', 'When will the sixth branch at Eastgate open?', { status: 'draft' }),
  outOfCorpus('q24', 'Will a cargo boat deliver books along the canal?'),
  outOfCorpus('q25', 'What is the population of Orvane?'),
  outOfCorpus('q26', 'Who designed the cathedral?'),
  outOfCorpus('q27', 'What is the weather forecast for tomorrow?'),
  outOfCorpus('q28', 'How do I renew a passport?'),
  outOfCorpus('q29', 'Which football team won the cup last season?'),
  outOfCorpus('q30', 'What is the price of a train ticket to the coast?'),
]
