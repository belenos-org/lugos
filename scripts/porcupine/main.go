// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C

// Judges recorded races with Porcupine, as a second opinion on our own checks. For each folder
// <root>/<storage>/ it reads <seed>.log and prints one line of JSON per race: {"storage", "seed",
// "linearizable"}. `judge storage <root>` judges races over the port (FR-STO1) beside the check of
// recordStorageRace; it sees neither the index nor the last read that this check adds after the
// race; scripts/porcupine/run.sh runs it. `judge stores <root>` judges histories of the two stores
// (FR-STO5, stores.go); scripts/stores-campaign/run.sh runs it.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/anishathalye/porcupine"
)

// One line of the log: the start of an operation, then its end, under the same `who`.
type event struct {
	Who      string `json:"who"`
	Op       string `json:"op"`
	Outcome  string `json:"outcome"`
	Revision int    `json:"revision"`
	Change   string `json:"change"`
	Deleted  bool   `json:"deleted"`
}

// The record: its revision (0: no record) and the change its body holds, or a mark.
type record struct {
	Revision int
	Change   string
	Deleted  bool
}

var model = porcupine.NondeterministicModel{
	Init: func() []interface{} { return []interface{}{record{}} },
	Step: func(state, input, output interface{}) []interface{} {
		held, asked, answer := state.(record), input.(event), output.(event)
		if asked.Op == "read" {
			// A read whose process died says nothing.
			if answer.Who == "" || held == (record{answer.Revision, answer.Change, answer.Deleted}) {
				return []interface{}{held}
			}
			return nil
		}
		moved := held.Revision != asked.Revision
		done := record{asked.Revision + 1, asked.Change, asked.Op == "delete"}
		if asked.Op == "delete" && (held.Deleted || held.Revision == 0) {
			moved = true
		}
		switch {
		case answer.Outcome == "ok" && !moved:
			return []interface{}{done}
		case answer.Outcome == "moved" && moved:
			return []interface{}{held}
		case answer.Outcome == "unknown" || answer.Who == "":
			if moved {
				return []interface{}{held}
			}
			return []interface{}{held, done}
		}
		return nil
	},
}

// Reads a log. `about` gives who speaks on a line, and whether the line is an answer in doubt.
func history[Event any](path string, about func(Event) (string, bool)) ([]porcupine.Operation, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var operations []porcupine.Operation
	started, clients := map[string]int{}, map[string]int{}
	line := int64(0)
	for scanner := bufio.NewScanner(file); scanner.Scan(); line++ {
		var read, none Event
		if err := json.Unmarshal(scanner.Bytes(), &read); err != nil {
			return nil, fmt.Errorf("%s:%d: %w", path, line+1, err)
		}
		who, unknown := about(read)
		at, known := started[who]
		if !known {
			worker, _, _ := strings.Cut(who, ".")
			if _, seen := clients[worker]; !seen {
				clients[worker] = len(clients)
			}
			started[who] = len(operations)
			operations = append(operations, porcupine.Operation{
				ClientId: clients[worker], Input: read, Call: line, Output: none, Return: -1,
			})
			continue
		}
		operations[at].Output = read
		if !unknown {
			operations[at].Return = line
		}
	}
	// What nobody can vouch for may still happen after everything else.
	for at := range operations {
		if operations[at].Return < 0 {
			operations[at].Return = line + int64(at)
		}
	}
	return operations, nil
}

func main() {
	if len(os.Args) != 3 || (os.Args[1] != "storage" && os.Args[1] != "stores") {
		fmt.Fprintln(os.Stderr, "use: judge storage|stores <root>")
		os.Exit(1)
	}
	logs, _ := filepath.Glob(filepath.Join(os.Args[2], "*", "*.log"))
	if len(logs) == 0 {
		fmt.Fprintln(os.Stderr, "porcupine: no race to judge")
		os.Exit(1)
	}
	judge, read := model.ToModel(), func(path string) ([]porcupine.Operation, error) {
		return history(path, func(line event) (string, bool) { return line.Who, line.Outcome == "unknown" })
	}
	if os.Args[1] == "stores" {
		judge, read = storeModel.ToModel(), func(path string) ([]porcupine.Operation, error) {
			return history(path, func(line storeEvent) (string, bool) { return line.Who, line.Kind == "unknown" })
		}
	}
	for _, path := range logs {
		operations, err := read(path)
		if err != nil {
			fmt.Fprintln(os.Stderr, "porcupine:", err)
			os.Exit(1)
		}
		result := porcupine.CheckOperationsTimeout(judge, operations, time.Minute)
		if result == porcupine.Unknown || len(operations) == 0 {
			fmt.Fprintln(os.Stderr, "porcupine: no verdict on", path)
			os.Exit(1)
		}
		said, _ := json.Marshal(map[string]any{
			"storage":      filepath.Base(filepath.Dir(path)),
			"seed":         strings.TrimSuffix(filepath.Base(path), ".log"),
			"linearizable": result == porcupine.Ok,
		})
		fmt.Println(string(said))
	}
}
