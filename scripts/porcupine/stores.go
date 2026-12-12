// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

// Judges the histories of the two stores (FR-STO5): a run with its leases and releases, an
// approval and its answers, and the state saved beside an approval. The model is written from the
// contracts of RunStore and ApprovalStore, apart from the one in TypeScript that the normal gate
// runs (test/support/linearizable.ts of @lugos/stores), so that one mistake does not hide in both.
package main

import (
	"encoding/json"

	"github.com/anishathalye/porcupine"
)

// A record, as an answer shows it.
type seen struct {
	Version    int               `json:"version"`
	Status     string            `json:"status"`
	Owner      string            `json:"owner"`
	Expires    int               `json:"expires"`
	Step       int               `json:"step"`
	Journal    map[string]string `json:"journal"`
	By         string            `json:"by"`
	AnsweredBy string            `json:"answeredBy"`
	Claimed    bool              `json:"claimed"`
}

// One line of the log: what is asked, then what is answered, under the same `who`.
type storeEvent struct {
	Who     string `json:"who"`
	On      string `json:"on"`
	Op      string `json:"op"`
	Version int    `json:"version"`
	Owner   string `json:"owner"`
	Expires int    `json:"expires"`
	Now     int    `json:"now"`
	Key     string `json:"key"`
	Step    int    `json:"step"`
	Status  string `json:"status"`
	Kind    string `json:"kind"`
	Held    *seen  `json:"held"`
}

// The state of the model: a record and its journal as one text, so that states compare.
type entity struct {
	Exists                           bool
	Version, Expires, Step           int
	Status, Owner, By, Answerer, Log string
	Claimed                          bool
}

func journalText(journal map[string]string) string {
	if len(journal) == 0 {
		return "{}"
	}
	text, _ := json.Marshal(journal) // Sorts the keys.
	return string(text)
}

func entityOf(s seen) entity {
	return entity{true, s.Version, s.Expires, s.Step, s.Status, s.Owner, s.By, s.AnsweredBy, journalText(s.Journal), s.Claimed}
}

// Whether a change is accepted, then the record it leaves.
func accepted(is entity, asked storeEvent) (bool, entity) {
	next := is
	switch asked.On + " " + asked.Op {
	case "run create":
		next = entity{Exists: true, Status: "running", Owner: asked.Owner, Expires: asked.Expires, Log: "{}"}
		return !is.Exists, next
	case "run acquire":
		free := is.Owner == "" || is.Expires <= asked.Now
		next.Version, next.Status, next.Owner, next.Expires = is.Version+1, "running", asked.Owner, asked.Expires
		return is.Status != "ended" && free && is.Version == asked.Version, next
	case "run write":
		mine := is.Exists && is.Owner == asked.Owner && is.Version == asked.Version
		next.Expires = asked.Expires
		if asked.Expires == 0 {
			next.Owner = "" // Released.
		}
		if asked.Step != 0 {
			next.Step = asked.Step
		}
		if asked.Status != "" {
			next.Status = asked.Status
		}
		if asked.Key != "" {
			journal := map[string]string{}
			_ = json.Unmarshal([]byte(is.Log), &journal)
			journal[asked.Key] = asked.Who
			next.Log = journalText(journal)
		}
		return mine && is.Status != "ended", next
	case "approval put":
		return !is.Exists, entity{Exists: true, Status: "pending", By: asked.Who, Log: "{}"}
	case "approval answer":
		next.Version, next.Status, next.Answerer = is.Version+1, asked.Status, asked.Who
		return is.Version == asked.Version, next
	case "state save":
		return true, entity{Exists: true, Version: is.Version + 1, Step: asked.Step, Log: "{}"}
	case "state claim":
		next.Claimed = true
		return !is.Claimed && is.Version == asked.Version, next
	}
	panic("no operation named " + asked.On + " " + asked.Op)
}

var storeModel = porcupine.NondeterministicModel{
	// Each record of a history is judged apart.
	Partition: func(history []porcupine.Operation) [][]porcupine.Operation {
		parts := map[string][]porcupine.Operation{}
		for _, operation := range history {
			on := operation.Input.(storeEvent).On
			parts[on] = append(parts[on], operation)
		}
		var all [][]porcupine.Operation
		for _, part := range parts {
			all = append(all, part)
		}
		return all
	},
	Init: func() []interface{} { return []interface{}{entity{}} },
	Step: func(state, input, output interface{}) []interface{} {
		is, asked, answer := state.(entity), input.(storeEvent), output.(storeEvent)
		shows := func(one entity) bool { return answer.Held != nil && entityOf(*answer.Held) == one }
		same := []interface{}{is}
		if asked.Op == "load" || asked.Op == "get" {
			if answer.Who == "" || answer.Kind == "unknown" || answer.Kind == "busy" ||
				(answer.Kind == "missing" && !is.Exists) || (answer.Kind == "ok" && is.Exists && shows(is)) {
				return same
			}
			return nil
		}
		creates := asked.Op == "create" || asked.Op == "put" || asked.Op == "save" || asked.Op == "write"
		missing := !creates && !is.Exists
		yes, next := accepted(is, asked)
		yes = yes && !missing
		// Whether this operation answers with the record.
		record := asked.Op == "acquire" || asked.Op == "put" || asked.Op == "answer" || asked.Op == "claim"
		switch answer.Kind {
		case "ok":
			if yes && (!record || shows(next)) {
				return []interface{}{next}
			}
		case "conflict":
			if !yes && !missing && asked.Op != "write" && (!record || shows(is)) {
				return same
			}
		case "lost":
			if !yes && asked.Op == "write" {
				return same
			}
		case "missing":
			if missing {
				return same
			}
		case "busy": // Given up: nothing changed.
			return same
		case "unknown", "": // Doubtful, or its process died: done, or not.
			if yes {
				return []interface{}{is, next}
			}
			return same
		}
		return nil
	},
}
