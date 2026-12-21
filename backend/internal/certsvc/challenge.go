package certsvc

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// challengeTesterURL is an outside service that fetches the test URL for us.
// The check must come from the internet, as Let's Encrypt's does: fetching from
// inside the container would report "ok" for domains Let's Encrypt cannot reach,
// and would let users probe addresses and ports on the internal network.
var challengeTesterURL = "https://www.site24x7.com/tools/restapi-tester"

var challengeCheck = defaultChallengeCheck

const challengeFailed = "failed"

// testerResult is the part of the tester's JSON reply that is used.
type testerResult struct {
	ResponseCode any          `json:"responsecode"`
	HTMLResponse string       `json:"htmlresponse"`
	Reason       string       `json:"reason"`
	Error        *testerError `json:"error"`
}

type testerError struct {
	Msg string `json:"msg"`
}

func defaultChallengeCheck(ctx context.Context, domain string) string {
	if domain == "" || strings.ContainsAny(domain, "/\\ \t") {
		return "other:Invalid domain or IP"
	}
	slog.Info("testing http challenge", "domain", domain)
	target := "http://" + domain + "/.well-known/acme-challenge/test-challenge"
	form := url.Values{
		"method":      {"G"},
		"url":         {target},
		"bodytype":    {"T"},
		"requestbody": {""},
		"headername":  {"User-Agent"},
		"headervalue": {"None"},
		"locationid":  {"1"},
		"ch":          {"false"},
		"cc":          {"false"},
	}
	reqCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, challengeTesterURL, strings.NewReader(form.Encode()))
	if err != nil {
		return challengeFailed
	}
	req.Header.Set("User-Agent", "Mozilla/5.0")
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	// http.DefaultTransport honours HTTP(S)_PROXY, as the Node ProxyAgent did.
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		slog.Warn("http challenge test failed", "domain", domain, "err", err.Error())
		return challengeFailed
	}
	defer func() {
		if err := resp.Body.Close(); err != nil {
			return
		}
	}()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return challengeFailed
	}
	if resp.StatusCode != http.StatusOK {
		slog.Warn("http challenge test failed", "domain", domain, "status", resp.StatusCode)
		return challengeFailed
	}
	var result testerResult
	if err := json.Unmarshal(body, &result); err != nil {
		slog.Warn("http challenge test reply could not be parsed", "domain", domain, "err", err.Error())
		return challengeFailed
	}
	return classifyTesterResult(result)
}

func classifyTesterResult(result testerResult) string {
	if result.Error != nil {
		return "other:" + result.Error.Msg
	}
	code := responseCode(result.ResponseCode)
	switch {
	case code == "200" && result.HTMLResponse == "Success":
		return "ok"
	case code == "200":
		return "wrong-data"
	case code == "404":
		return "404"
	case code == "0" || strings.EqualFold(result.Reason, "host unavailable"):
		return "no-host"
	default:
		return "other:" + code
	}
}

func responseCode(v any) string {
	switch c := v.(type) {
	case string:
		return c
	case float64:
		return fmt.Sprintf("%.0f", c)
	case nil:
		return ""
	default:
		return fmt.Sprint(c)
	}
}
