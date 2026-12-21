package errs

import (
	"errors"
	"testing"
)

func TestConstructors(t *testing.T) {
	prev := errors.New("cause")
	e := Permission(prev)
	if e.Error() != "Permission Denied" || e.Unwrap() != prev || e.Status != 403 || !e.Public {
		t.Fatalf("%+v", e)
	}
	if NotFound("").Error() != "Not Found" {
		t.Fatal(NotFound(""))
	}
	if NotFound("9").Error() != "Not Found - 9" {
		t.Fatal(NotFound("9"))
	}
	if TokenRevoked("revoked").Status != 401 {
		t.Fatal(TokenRevoked("revoked"))
	}
	auth := Auth("nope", "error.nope")
	if auth.MessageI18n != "error.nope" || auth.Status != 400 {
		t.Fatal(auth)
	}
	internal := Internal("boom", prev)
	if internal.Public || internal.Unwrap() != prev || internal.Status != 500 {
		t.Fatal(internal)
	}
	if InternalValidation("bad").Public || InternalValidation("bad").Status != 400 {
		t.Fatal(InternalValidation("bad"))
	}
	if Configuration("cfg").Name != "ConfigurationError" {
		t.Fatal(Configuration("cfg"))
	}
	unsafe := UnsafeNginx("inject")
	if !unsafe.UnsafeNginx || !unsafe.Public {
		t.Fatal(unsafe)
	}
	vd := ValidationDebug("bad", map[string]any{"f": 1})
	if vd.Debug == nil || vd.Error() != "bad" {
		t.Fatal(vd)
	}
	rl := RateLimited(3)
	if rl.Status != 429 || rl.Debug != 3 {
		t.Fatal(rl)
	}
	if Wrap(nil, "x").Name != "InternalError" {
		t.Fatal(Wrap(nil, "x"))
	}
	if Wrap(e, "ignored") != e {
		t.Fatal("wrap should return existing")
	}
	wrapped := Wrap(prev, "outer")
	if wrapped.Public || wrapped.Unwrap() != prev || wrapped.Error() == "" {
		t.Fatal(wrapped)
	}
	blank := &Error{Name: "OnlyName"}
	if blank.Error() != "OnlyName" {
		t.Fatal(blank.Error())
	}
}
