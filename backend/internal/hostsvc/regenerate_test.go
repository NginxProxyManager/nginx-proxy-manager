package hostsvc

import (
	"fmt"
	"os"
	"strings"
	"testing"

	"npm/internal/nginx"
)

func TestRegenerateAll(t *testing.T) {
	proxy, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("regen.example.test"),
		ForwardScheme: new(schemeHTTP),
		ForwardHost:   new("127.0.0.1"),
		ForwardPort:   new(8080),
	})
	if err != nil {
		t.Fatal(err)
	}
	redir, err := CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames:       strs("regen-redir.example.test"),
		ForwardDomainName: new("target.example.test"),
		ForwardScheme:     new("auto"),
		ForwardHTTPCode:   new(301),
	})
	if err != nil {
		t.Fatal(err)
	}
	dead, err := CreateDeadHost(admin(), DeadInput{DomainNames: strs("regen-dead.example.test")})
	if err != nil {
		t.Fatal(err)
	}
	stream, err := CreateStream(admin(), StreamInput{
		IncomingPort:   new(4455),
		ForwardingHost: new("127.0.0.1"),
		ForwardingPort: new(4456),
		TCPForwarding:  new(true),
	})
	if err != nil {
		t.Fatal(err)
	}
	disabled, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames:   strs("regen-off.example.test"),
		ForwardScheme: new(schemeHTTP),
		ForwardHost:   new("127.0.0.1"),
		ForwardPort:   new(8081),
		Enabled:       new(false),
	})
	if err != nil {
		t.Fatal(err)
	}

	paths := []string{
		nginx.ConfigPath("proxy_host", proxy.ID),
		nginx.ConfigPath("redirection_host", redir.ID),
		nginx.ConfigPath("dead_host", dead.ID),
		nginx.ConfigPath("stream", stream.ID),
	}
	offPath := nginx.ConfigPath("proxy_host", disabled.ID)
	for _, p := range append(paths, offPath) {
		_ = os.Remove(p)
	}

	var logs []string
	logf := func(format string, args ...any) { logs = append(logs, fmt.Sprintf(format, args...)) }

	failed, err := RegenerateAll(true, logf)
	if err != nil || failed != 0 {
		t.Fatalf("dry run: failed=%d err=%v", failed, err)
	}
	for _, p := range paths {
		if _, err := os.Stat(p); err == nil {
			t.Fatalf("dry run wrote %s", p)
		}
	}
	if !strings.Contains(strings.Join(logs, "\n"), "Skipping generation of config #"+fmt.Sprint(stream.ID)+": port 4455") {
		t.Fatalf("dry run should list the stream by port: %v", logs)
	}

	logs = nil
	failed, err = RegenerateAll(false, logf)
	if err != nil || failed != 0 {
		t.Fatalf("regenerate: failed=%d err=%v", failed, err)
	}
	for _, p := range paths {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("config not regenerated: %v", err)
		}
	}
	if _, err := os.Stat(offPath); err == nil {
		t.Fatal("disabled host must not be regenerated")
	}
	if !strings.Contains(strings.Join(logs, "\n"), "Regenerating config #"+fmt.Sprint(proxy.ID)+": regen.example.test") {
		t.Fatalf("expected proxy host in log: %v", logs)
	}
}
