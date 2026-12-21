package certsvc

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"npm/internal/access"
)

func TestChallengeCheckUsesExternalTester(t *testing.T) {
	var gotURL string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Error(err)
		}
		gotURL = r.PostForm.Get("url")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"responsecode":"200","htmlresponse":"Success"}`))
	}))
	defer srv.Close()
	prev := challengeTesterURL
	challengeTesterURL = srv.URL
	t.Cleanup(func() { challengeTesterURL = prev })

	if got := defaultChallengeCheck(context.Background(), "example.test"); got != "ok" {
		t.Fatal(got)
	}
	if gotURL != "http://example.test/.well-known/acme-challenge/test-challenge" {
		t.Fatal(gotURL)
	}

	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "nope", http.StatusBadGateway)
	})
	if got := defaultChallengeCheck(context.Background(), "example.test"); got != "failed" {
		t.Fatal(got)
	}
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("not json"))
	})
	if got := defaultChallengeCheck(context.Background(), "example.test"); got != "failed" {
		t.Fatal(got)
	}
}

func TestClassifyTesterResult(t *testing.T) {
	cases := map[string]testerResult{
		"ok":                {ResponseCode: "200", HTMLResponse: "Success"},
		"wrong-data":        {ResponseCode: float64(200), HTMLResponse: "nginx"},
		"404":               {ResponseCode: "404"},
		"no-host":           {ResponseCode: "0"},
		"other:503":         {ResponseCode: float64(503)},
		"other:DNS failure": {Error: &testerError{Msg: "DNS failure"}},
	}
	for want, in := range cases {
		if got := classifyTesterResult(in); got != want {
			t.Errorf("%+v: got %q want %q", in, got, want)
		}
	}
	if got := classifyTesterResult(testerResult{ResponseCode: "500", Reason: "Host Unavailable"}); got != "no-host" {
		t.Fatal(got)
	}
}

func TestTestHTTPRejectsInvalidDomains(t *testing.T) {
	openDB(t)
	withRoots(t)
	called := false
	prev := challengeCheck
	challengeCheck = func(context.Context, string) string { called = true; return "ok" }
	t.Cleanup(func() { challengeCheck = prev })
	for _, bad := range []string{"127.0.0.1:3000", "a.test/x", "a b"} {
		if _, err := TestHTTP(context.Background(), access.Internal(), []string{"ok.example.test", bad}); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
	if called {
		t.Fatal("checked domains before validating them all")
	}
}
