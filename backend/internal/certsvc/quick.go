package certsvc

import (
	"context"
	"maps"

	"npm/internal/access"
	"npm/internal/hostsvc"
	"npm/internal/types"
)

var IssueForHost func(ctx context.Context, owner uint, domains []string) (uint, error)

func init() {
	IssueForHost = Quick
	hostsvc.CreateQuickCertificate = func(a *access.Access, domains []string, meta map[string]any) (uint, error) {
		if a == nil {
			a = access.Internal()
		}
		mapped := types.JSONMap{}
		maps.Copy(mapped, meta)
		view, err := Create(context.Background(), a, CreateInput{
			Provider:    providerLE,
			DomainNames: domains,
			Meta:        mapped,
		})
		if err != nil {
			return 0, err
		}
		return view.ID, nil
	}
}

// CreateQuickCertificate is exported.
func CreateQuickCertificate(ctx context.Context, owner uint, domains []string) (uint, error) {
	if owner == 0 {
		owner = 1
	}
	actor := access.Internal()
	actor.UserID = owner
	view, err := Create(ctx, actor, CreateInput{
		Provider:    providerLE,
		DomainNames: domains,
	})
	if err != nil {
		return 0, err
	}
	return view.ID, nil
}

// Quick is exported.
func Quick(ctx context.Context, owner uint, domains []string) (uint, error) {
	return CreateQuickCertificate(ctx, owner, domains)
}
