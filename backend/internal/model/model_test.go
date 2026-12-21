package model

import "testing"

func TestTableNames(t *testing.T) {
	names := []string{
		User{}.TableName(),
		Auth{}.TableName(),
		UserPermission{}.TableName(),
		Setting{}.TableName(),
		AuditLog{}.TableName(),
		ProxyHost{}.TableName(),
		RedirectionHost{}.TableName(),
		DeadHost{}.TableName(),
		Stream{}.TableName(),
		AccessList{}.TableName(),
		AccessListAuth{}.TableName(),
		AccessListClient{}.TableName(),
		Certificate{}.TableName(),
	}
	want := []string{
		"user", "auth", "user_permission", "setting", "audit_log",
		"proxy_host", "redirection_host", "dead_host", "stream",
		"access_list", "access_list_auth", "access_list_client", "certificate",
	}
	if len(names) != len(want) {
		t.Fatal(len(names))
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("%d: %s != %s", i, names[i], want[i])
		}
	}
}
