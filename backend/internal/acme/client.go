package acme

import "context"

type ObtainRequest struct {
	Email        string
	Domains      []string
	KeyType      string
	DNSProvider  string
	Credentials  string
	Propagation  int
	HasPropagate bool
	Directory    string
	Webroot      string
	AccountDir   string
}

type Material struct {
	Certificate []byte
	PrivateKey  []byte
}

type Issuer interface {
	Obtain(ctx context.Context, req ObtainRequest) (*Material, error)
	Revoke(ctx context.Context, certPEM []byte, directory, email, accountDir string) error
}

var Client Issuer = Lego{}
