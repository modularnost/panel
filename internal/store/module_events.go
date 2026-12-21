package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

type ModuleEvent struct {
	ID            int64           `json:"id"`
	Time          time.Time       `json:"time"`
	Source        string          `json:"source"`
	Type          string          `json:"type"`
	SchemaVersion int32           `json:"schema_version"`
	Data          json.RawMessage `json:"data"`
}

var ErrCursorExpired = errors.New("event cursor expired")
var ErrFutureCursor = errors.New("event cursor beyond log")

// Subscribe before reading the log so a commit between the query and wait
// cannot be missed. All consumers share one signal, never a queue of payloads.
func (d *DB) ModuleEventsChanged() <-chan struct{} {
	d.eventMu.Lock()
	defer d.eventMu.Unlock()
	if d.eventWake == nil {
		d.eventWake = make(chan struct{})
	}
	return d.eventWake
}

func (d *DB) notifyModuleEvents() {
	d.eventMu.Lock()
	defer d.eventMu.Unlock()
	if d.eventWake != nil {
		close(d.eventWake)
		d.eventWake = nil
	}
}

func (d *DB) PublishModuleEvent(ctx context.Context, e ModuleEvent) (ModuleEvent, error) {
	err := d.QueryRowContext(ctx, `INSERT INTO module_events (source,type,schema_version,data)
		VALUES (?,?,?,?) RETURNING id,at`, e.Source, e.Type, e.SchemaVersion, string(e.Data)).Scan(&e.ID, &e.Time)
	if err != nil {
		return ModuleEvent{}, fmt.Errorf("publish module event: %w", err)
	}
	d.notifyModuleEvents()
	return e, nil
}

type EventPage struct {
	Items  []ModuleEvent `json:"items"`
	Cursor int64         `json:"cursor"`
}

// Read the retention boundary and the page in the same snapshot.
// A negative cursor starts at the oldest retained event.
func (d *DB) ModuleEvents(ctx context.Context, cursor int64, services bool) (EventPage, error) {
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return EventPage{}, err
	}
	defer func() { _ = tx.Rollback() }()
	var first, last int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT min(id) FROM module_events),1),
		COALESCE((SELECT max(id) FROM module_events),0)`).Scan(&first, &last); err != nil {
		return EventPage{}, err
	}
	if cursor >= 0 && cursor < first-1 {
		return EventPage{}, ErrCursorExpired
	}
	if cursor > last {
		return EventPage{}, ErrFutureCursor
	}
	rows, err := tx.QueryContext(ctx, `SELECT id,at,source,type,schema_version,data FROM module_events
		WHERE id>? AND (source <> 'core' OR ?) ORDER BY id LIMIT 64`, cursor, services)
	if err != nil {
		return EventPage{}, err
	}
	defer rows.Close()
	events := []ModuleEvent{}
	for rows.Next() {
		var e ModuleEvent
		var data string
		if err := rows.Scan(&e.ID, &e.Time, &e.Source, &e.Type, &e.SchemaVersion, &data); err != nil {
			return EventPage{}, err
		}
		e.Data = json.RawMessage(data)
		events = append(events, e)
	}
	if len(events) > 0 {
		last = events[len(events)-1].ID
	}
	return EventPage{Items: events, Cursor: last}, rows.Err()
}
