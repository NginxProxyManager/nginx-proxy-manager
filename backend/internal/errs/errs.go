package errs

import "fmt"

type Error struct {
	Name        string
	Message     string
	MessageI18n string
	Status      int
	Public      bool
	Previous    error
	Debug       any
	UnsafeNginx bool
}

// Error is exported.
func (e *Error) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return e.Name
}

// Unwrap is exported.
func (e *Error) Unwrap() error { return e.Previous }

func newErr(name, message string, status int, public bool) *Error {
	return &Error{Name: name, Message: message, Status: status, Public: public}
}

// Permission is exported.
func Permission(previous error) *Error {
	e := newErr("PermissionError", "Permission Denied", 403, true)
	e.Previous = previous
	return e
}

// NotFound is exported.
func NotFound(id string) *Error {
	msg := "Not Found"
	if id != "" {
		msg = "Not Found - " + id
	}
	return newErr("ItemNotFoundError", msg, 404, true)
}

// TokenRevoked is exported.
func TokenRevoked(message string) *Error {
	return newErr("TokenRevokedError", message, 401, true)
}

// Auth is exported.
func Auth(message, i18n string) *Error {
	e := newErr("AuthError", message, 400, true)
	e.MessageI18n = i18n
	return e
}

// Internal is exported.
func Internal(message string, previous error) *Error {
	e := newErr("InternalError", message, 500, false)
	e.Previous = previous
	return e
}

// InternalValidation is exported.
func InternalValidation(message string) *Error {
	return newErr("InternalValidationError", message, 400, false)
}

// Configuration is exported.
func Configuration(message string) *Error {
	return newErr("ConfigurationError", message, 400, true)
}

// UnsafeNginx is exported.
func UnsafeNginx(message string) *Error {
	e := Configuration(message)
	e.UnsafeNginx = true
	return e
}

// Validation is exported.
func Validation(message string) *Error {
	return newErr("ValidationError", message, 400, true)
}

// ValidationDebug is exported.
func ValidationDebug(message string, debug any) *Error {
	e := Validation(message)
	e.Debug = debug
	return e
}

// RateLimited is exported.
func RateLimited(retryAfter int) *Error {
	e := newErr("RateLimitError", "Too Many Requests", 429, true)
	e.Debug = retryAfter
	return e
}

// Wrap is exported.
func Wrap(err error, message string) *Error {
	if err == nil {
		return Internal(message, nil)
	}
	if e, ok := err.(*Error); ok {
		return e
	}
	return Internal(fmt.Sprintf("%s: %s", message, err.Error()), err)
}
