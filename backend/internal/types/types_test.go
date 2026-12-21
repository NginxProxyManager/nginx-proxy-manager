package types

import (
	"encoding/json"
	"testing"
	"time"
)

func TestBoolInt(t *testing.T) {
	var b BoolInt
	if v, err := BoolInt(true).Value(); err != nil || v != int64(1) {
		t.Fatalf("true value %v %v", v, err)
	}
	if v, err := BoolInt(false).Value(); err != nil || v != int64(0) {
		t.Fatalf("false value %v %v", v, err)
	}
	for _, src := range []any{nil, true, false, int64(2), int32(0), int(1), []byte(" true "), []byte("0"), "1", "FALSE", "no"} {
		if err := b.Scan(src); err != nil {
			t.Fatal(err)
		}
	}
	if err := b.Scan(1.5); err == nil {
		t.Fatal("expected scan error")
	}
	raw, err := BoolInt(true).MarshalJSON()
	if err != nil || string(raw) != "true" {
		t.Fatalf("marshal %s %v", raw, err)
	}
	raw, _ = BoolInt(false).MarshalJSON()
	if string(raw) != "false" {
		t.Fatalf("marshal false %s", raw)
	}
	for _, in := range []string{"true", "1", "false", "0", jsonNull} {
		if err := b.UnmarshalJSON([]byte(in)); err != nil {
			t.Fatal(err)
		}
	}
	if err := b.UnmarshalJSON([]byte(`"yes"`)); err == nil {
		t.Fatal("expected json error")
	}
}

func TestDBTime(t *testing.T) {
	zero := DBTime{}
	if v, err := zero.Value(); err != nil || v != nil {
		t.Fatalf("zero value %v %v", v, err)
	}
	now := Now()
	v, err := now.Value()
	if err != nil || v == nil {
		t.Fatal(err)
	}
	var scanned DBTime
	if err := scanned.Scan(nil); err != nil || scanned.Valid {
		t.Fatal(err)
	}
	if err := scanned.Scan(time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)); err != nil || !scanned.Valid {
		t.Fatal(err)
	}
	for _, raw := range []any{
		[]byte("2020-01-02 03:04:05"),
		"2020-01-02T03:04:05Z",
		"2020-01-02T03:04:05.000Z",
		"2020-01-02T03:04:05+00:00",
		"2020-01-02T03:04:05.123456789Z",
		"2020-01-02T03:04:05",
		"   ",
		"",
	} {
		if err := scanned.Scan(raw); err != nil {
			t.Fatalf("scan %v: %v", raw, err)
		}
	}
	if err := scanned.Scan(1); err == nil {
		t.Fatal("expected type error")
	}
	if err := scanned.Scan("not-a-time"); err == nil {
		t.Fatal("expected parse error")
	}
	raw, err := (DBTime{}).MarshalJSON()
	if err != nil || string(raw) != jsonNull {
		t.Fatalf("null marshal %s %v", raw, err)
	}
	raw, err = now.MarshalJSON()
	if err != nil || string(raw) == jsonNull {
		t.Fatal(err)
	}
	if err := scanned.UnmarshalJSON([]byte(jsonNull)); err != nil || scanned.Valid {
		t.Fatal(err)
	}
	if err := scanned.UnmarshalJSON(nil); err != nil {
		t.Fatal(err)
	}
	if err := scanned.UnmarshalJSON([]byte(`"2020-01-02 03:04:05"`)); err != nil || !scanned.Valid {
		t.Fatal(err)
	}
	if err := scanned.UnmarshalJSON([]byte("1")); err == nil {
		t.Fatal("expected unmarshal error")
	}
}

func TestJSONMap(t *testing.T) {
	var m JSONMap
	if v, err := m.Value(); err != nil || v != "{}" {
		t.Fatalf("nil value %v %v", v, err)
	}
	m = JSONMap{"a": 1}
	if _, err := m.Value(); err != nil {
		t.Fatal(err)
	}
	if err := m.Scan(nil); err != nil || len(m) != 0 {
		t.Fatal(err)
	}
	if err := m.Scan([]byte(`{"b":"c"}`)); err != nil || m["b"] != "c" {
		t.Fatal(err)
	}
	if err := m.Scan("  "); err != nil {
		t.Fatal(err)
	}
	if err := m.Scan(1); err == nil {
		t.Fatal("expected scan error")
	}
	if err := m.Scan("{"); err == nil {
		t.Fatal("expected json error")
	}
	raw, err := JSONMap(nil).MarshalJSON()
	if err != nil || string(raw) != "{}" {
		t.Fatal(err)
	}
	if err := m.UnmarshalJSON([]byte(jsonNull)); err != nil {
		t.Fatal(err)
	}
	if err := m.UnmarshalJSON([]byte(`{"z":true}`)); err != nil || m["z"] != true {
		t.Fatal(err)
	}
	if err := m.UnmarshalJSON([]byte("[")); err == nil {
		t.Fatal("expected unmarshal error")
	}
}

func TestJSONStrings(t *testing.T) {
	var s JSONStrings
	if v, err := s.Value(); err != nil || v != "[]" {
		t.Fatalf("%v %v", v, err)
	}
	if _, err := (JSONStrings{"a"}).Value(); err != nil {
		t.Fatal(err)
	}
	if err := s.Scan(nil); err != nil {
		t.Fatal(err)
	}
	if err := s.Scan([]byte(`["a","b"]`)); err != nil || len(s) != 2 {
		t.Fatal(err)
	}
	if err := s.Scan(jsonNull); err != nil || len(s) != 0 {
		t.Fatal(err)
	}
	if err := s.Scan("[]"); err != nil {
		t.Fatal(err)
	}
	if err := s.Scan(3); err == nil {
		t.Fatal("expected scan error")
	}
	if err := s.Scan("{"); err == nil {
		t.Fatal("expected json error")
	}
	raw, err := JSONStrings(nil).MarshalJSON()
	if err != nil || string(raw) != "[]" {
		t.Fatal(err)
	}
	if err := s.UnmarshalJSON([]byte(jsonNull)); err != nil {
		t.Fatal(err)
	}
	if err := s.UnmarshalJSON([]byte("[]")); err != nil || s == nil {
		t.Fatal("nil slice")
	}
	if err := s.UnmarshalJSON([]byte("{}")); err == nil {
		t.Fatal("expected unmarshal error")
	}
	b, err := json.Marshal(JSONStrings{"x"})
	if err != nil || string(b) != `["x"]` {
		t.Fatal(string(b), err)
	}
}

func TestJSONAny(t *testing.T) {
	var a JSONAny
	if v, err := a.Value(); err != nil || v != "[]" {
		t.Fatalf("%v %v", v, err)
	}
	if _, err := (JSONAny{"a", 1}).Value(); err != nil {
		t.Fatal(err)
	}
	if err := a.Scan(nil); err != nil {
		t.Fatal(err)
	}
	if err := a.Scan([]byte(`[1,"b"]`)); err != nil || len(a) != 2 {
		t.Fatal(err)
	}
	if err := a.Scan(jsonNull); err != nil {
		t.Fatal(err)
	}
	if err := a.Scan(`{"k":1}`); err != nil || len(a) != 1 {
		t.Fatal(err)
	}
	if err := a.Scan(true); err == nil {
		t.Fatal("expected scan error")
	}
	if err := a.Scan("not-json"); err == nil {
		t.Fatal("expected json error")
	}
	raw, err := JSONAny(nil).MarshalJSON()
	if err != nil || string(raw) != "[]" {
		t.Fatal(err)
	}
	if err := a.UnmarshalJSON([]byte(jsonNull)); err != nil {
		t.Fatal(err)
	}
	if err := a.UnmarshalJSON([]byte(`[true]`)); err != nil || len(a) != 1 {
		t.Fatal(err)
	}
	if err := a.UnmarshalJSON([]byte(`{}`)); err == nil {
		t.Fatal("expected unmarshal error")
	}
}
