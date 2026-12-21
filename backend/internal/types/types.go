package types

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

type BoolInt bool

// Value is exported.
func (b BoolInt) Value() (driver.Value, error) {
	if b {
		return int64(1), nil
	}
	return int64(0), nil
}

// Scan is exported.
func (b *BoolInt) Scan(src any) error {
	switch v := src.(type) {
	case nil:
		*b = false
	case bool:
		*b = BoolInt(v)
	case int64:
		*b = BoolInt(v != 0)
	case int32:
		*b = BoolInt(v != 0)
	case int:
		*b = BoolInt(v != 0)
	case []byte:
		s := strings.TrimSpace(string(v))
		*b = BoolInt(s == "1" || strings.EqualFold(s, "true"))
	case string:
		*b = BoolInt(v == "1" || strings.EqualFold(v, "true"))
	default:
		return fmt.Errorf("bool scan: %T", src)
	}
	return nil
}

// MarshalJSON is exported.
func (b BoolInt) MarshalJSON() ([]byte, error) {
	if b {
		return []byte("true"), nil
	}
	return []byte("false"), nil
}

// UnmarshalJSON is exported.
func (b *BoolInt) UnmarshalJSON(data []byte) error {
	s := strings.TrimSpace(string(data))
	switch s {
	case "true", "1":
		*b = true
	case "false", "0", jsonNull:
		*b = false
	default:
		return fmt.Errorf("bool json: %s", s)
	}
	return nil
}

type DBTime struct {
	time.Time
	Valid bool
}

// Now is exported.
func Now() DBTime {
	return DBTime{Time: time.Now().UTC().Truncate(time.Second), Valid: true}
}

// Value is exported.
func (t DBTime) Value() (driver.Value, error) {
	if !t.Valid || t.IsZero() {
		return nil, nil
	}
	return t.Time.UTC().Format("2006-01-02 15:04:05"), nil
}

// Scan is exported.
func (t *DBTime) Scan(src any) error {
	if src == nil {
		*t = DBTime{}
		return nil
	}
	var raw string
	switch v := src.(type) {
	case time.Time:
		*t = DBTime{Time: v.UTC(), Valid: true}
		return nil
	case []byte:
		raw = string(v)
	case string:
		raw = v
	default:
		return fmt.Errorf("time scan: %T", src)
	}
	raw = strings.TrimSpace(raw)
	if raw == "" {
		*t = DBTime{}
		return nil
	}
	layouts := []string{
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05Z",
		"2006-01-02T15:04:05.000Z",
		time.RFC3339,
		time.RFC3339Nano,
		"2006-01-02T15:04:05",
	}
	var parsed time.Time
	var err error
	for _, layout := range layouts {
		parsed, err = time.Parse(layout, raw)
		if err == nil {
			*t = DBTime{Time: parsed.UTC(), Valid: true}
			return nil
		}
	}
	return fmt.Errorf("time parse %q: %w", raw, err)
}

// MarshalJSON is exported.
func (t DBTime) MarshalJSON() ([]byte, error) {
	if !t.Valid || t.IsZero() {
		return []byte(jsonNull), nil
	}
	return json.Marshal(t.Time.UTC().Format("2006-01-02T15:04:05.000Z"))
}

// UnmarshalJSON is exported.
func (t *DBTime) UnmarshalJSON(data []byte) error {
	if string(data) == jsonNull || len(data) == 0 {
		*t = DBTime{}
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	return t.Scan(s)
}

type JSONMap map[string]any

// Value is exported.
func (m JSONMap) Value() (driver.Value, error) {
	if m == nil {
		return "{}", nil
	}
	b, err := json.Marshal(m)
	return string(b), err
}

// Scan is exported.
func (m *JSONMap) Scan(src any) error {
	if src == nil {
		*m = JSONMap{}
		return nil
	}
	var b []byte
	switch v := src.(type) {
	case []byte:
		b = v
	case string:
		b = []byte(v)
	default:
		return fmt.Errorf("json map scan: %T", src)
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		*m = JSONMap{}
		return nil
	}
	out := JSONMap{}
	if err := json.Unmarshal(b, &out); err != nil {
		return err
	}
	*m = out
	return nil
}

// MarshalJSON is exported.
func (m JSONMap) MarshalJSON() ([]byte, error) {
	if m == nil {
		return []byte("{}"), nil
	}
	return json.Marshal(map[string]any(m))
}

// UnmarshalJSON is exported.
func (m *JSONMap) UnmarshalJSON(data []byte) error {
	if string(data) == jsonNull {
		*m = JSONMap{}
		return nil
	}
	out := map[string]any{}
	if err := json.Unmarshal(data, &out); err != nil {
		return err
	}
	*m = out
	return nil
}

type JSONStrings []string

// Value is exported.
func (s JSONStrings) Value() (driver.Value, error) {
	if s == nil {
		return "[]", nil
	}
	b, err := json.Marshal([]string(s))
	return string(b), err
}

// Scan is exported.
func (s *JSONStrings) Scan(src any) error {
	if src == nil {
		*s = JSONStrings{}
		return nil
	}
	var b []byte
	switch v := src.(type) {
	case []byte:
		b = v
	case string:
		b = []byte(v)
	default:
		return fmt.Errorf("json strings scan: %T", src)
	}
	if len(strings.TrimSpace(string(b))) == 0 || string(b) == jsonNull {
		*s = JSONStrings{}
		return nil
	}
	var out []string
	if err := json.Unmarshal(b, &out); err != nil {
		return err
	}
	if out == nil {
		out = []string{}
	}
	*s = out
	return nil
}

// MarshalJSON is exported.
func (s JSONStrings) MarshalJSON() ([]byte, error) {
	if s == nil {
		return []byte("[]"), nil
	}
	return json.Marshal([]string(s))
}

// UnmarshalJSON is exported.
func (s *JSONStrings) UnmarshalJSON(data []byte) error {
	if string(data) == jsonNull {
		*s = JSONStrings{}
		return nil
	}
	var out []string
	if err := json.Unmarshal(data, &out); err != nil {
		return err
	}
	if out == nil {
		out = []string{}
	}
	*s = out
	return nil
}

type JSONAny []any

// Value is exported.
func (a JSONAny) Value() (driver.Value, error) {
	if a == nil {
		return "[]", nil
	}
	b, err := json.Marshal([]any(a))
	return string(b), err
}

// Scan is exported.
func (a *JSONAny) Scan(src any) error {
	if src == nil {
		*a = JSONAny{}
		return nil
	}
	var b []byte
	switch v := src.(type) {
	case []byte:
		b = v
	case string:
		b = []byte(v)
	default:
		return fmt.Errorf("json any scan: %T", src)
	}
	if len(strings.TrimSpace(string(b))) == 0 || string(b) == jsonNull {
		*a = JSONAny{}
		return nil
	}
	var out []any
	if err := json.Unmarshal(b, &out); err != nil {
		var one any
		if err2 := json.Unmarshal(b, &one); err2 != nil {
			return err
		}
		*a = JSONAny{one}
		return nil
	}
	*a = out
	return nil
}

// MarshalJSON is exported.
func (a JSONAny) MarshalJSON() ([]byte, error) {
	if a == nil {
		return []byte("[]"), nil
	}
	return json.Marshal([]any(a))
}

// UnmarshalJSON is exported.
func (a *JSONAny) UnmarshalJSON(data []byte) error {
	if string(data) == jsonNull {
		*a = JSONAny{}
		return nil
	}
	var out []any
	if err := json.Unmarshal(data, &out); err != nil {
		return err
	}
	*a = out
	return nil
}
