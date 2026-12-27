package hostsvc

import (
	"testing"

	"npm/internal/access"
	"npm/internal/database"
	"npm/internal/model"
	"npm/internal/types"
)

func attachCert(t *testing.T, owner uint) uint {
	t.Helper()
	row := model.Certificate{
		CreatedOn: types.Now(), ModifiedOn: types.Now(), ExpiresOn: types.Now(), OwnerUserID: owner,
		Provider: "other", NiceName: "attach", DomainNames: types.JSONStrings{}, Meta: types.JSONMap{},
	}
	if err := database.DB().Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	return row.ID
}

func attachList(t *testing.T, a *access.Access) uint {
	t.Helper()
	row, err := CreateAccessList(a, AccessListInput{Name: new("attach")})
	if err != nil {
		t.Fatal(err)
	}
	return row.ID
}

func attachLocations(listID uint) *[]LocationInput {
	return &[]LocationInput{{
		Path: "/a", ForwardScheme: schemeHTTP, ForwardHost: "127.0.0.1", ForwardPort: 8080, AccessListID: &listID,
	}}
}

func TestUpdateKeepsOwnDomains(t *testing.T) {
	names := func(kind string) *[]string { return strs(kind+"1.keep.example.test", kind+"2.keep.example.test") }
	proxy, err := CreateProxyHost(admin(), ProxyInput{
		DomainNames: names("proxy"), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(8080),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateProxyHost(admin(), proxy.ID, ProxyInput{DomainNames: names("proxy")}); err != nil {
		t.Fatal(err)
	}
	redir, err := CreateRedirectionHost(admin(), RedirectionInput{
		DomainNames: names("redir"), ForwardDomainName: new("other.example.test"), ForwardHTTPCode: new(301),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateRedirectionHost(admin(), redir.ID, RedirectionInput{DomainNames: names("redir")}); err != nil {
		t.Fatal(err)
	}
	dead, err := CreateDeadHost(admin(), DeadInput{DomainNames: names("dead")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateDeadHost(admin(), dead.ID, DeadInput{DomainNames: names("dead")}); err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateDeadHost(admin(), dead.ID, DeadInput{DomainNames: names("proxy")}); err == nil {
		t.Fatal("domains of another host must stay refused")
	}
}

func TestAttachCertificate(t *testing.T) {
	a := manager()
	theirs, own := attachCert(t, 1), attachCert(t, a.UserID)
	ref := func(id uint) CertificateRef { return CertificateRef{Set: true, ID: id} }

	kinds := map[string]struct {
		create func(domain string, port int, cert CertificateRef) (uint, error)
		update func(id uint, cert CertificateRef) error
		model  any
	}{
		"proxy": {
			func(domain string, _ int, cert CertificateRef) (uint, error) {
				row, err := CreateProxyHost(a, ProxyInput{
					DomainNames: strs(domain), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"),
					ForwardPort: new(8080), Certificate: cert,
				})
				if err != nil {
					return 0, err
				}
				return row.ID, nil
			},
			func(id uint, cert CertificateRef) error {
				_, err := UpdateProxyHost(a, id, ProxyInput{Certificate: cert})
				return err
			},
			&model.ProxyHost{},
		},
		"redirection": {
			func(domain string, _ int, cert CertificateRef) (uint, error) {
				row, err := CreateRedirectionHost(a, RedirectionInput{
					DomainNames: strs(domain), ForwardDomainName: new("other.example.test"), ForwardHTTPCode: new(301),
					Certificate: cert,
				})
				if err != nil {
					return 0, err
				}
				return row.ID, nil
			},
			func(id uint, cert CertificateRef) error {
				_, err := UpdateRedirectionHost(a, id, RedirectionInput{Certificate: cert})
				return err
			},
			&model.RedirectionHost{},
		},
		"dead": {
			func(domain string, _ int, cert CertificateRef) (uint, error) {
				row, err := CreateDeadHost(a, DeadInput{DomainNames: strs(domain), Certificate: cert})
				if err != nil {
					return 0, err
				}
				return row.ID, nil
			},
			func(id uint, cert CertificateRef) error {
				_, err := UpdateDeadHost(a, id, DeadInput{Certificate: cert})
				return err
			},
			&model.DeadHost{},
		},
		"stream": {
			func(_ string, port int, cert CertificateRef) (uint, error) {
				row, err := CreateStream(a, StreamInput{
					IncomingPort: &port, ForwardingHost: new("127.0.0.1"), ForwardingPort: new(80),
					TCPForwarding: new(true), Certificate: cert,
				})
				if err != nil {
					return 0, err
				}
				return row.ID, nil
			},
			func(id uint, cert CertificateRef) error {
				_, err := UpdateStream(a, id, StreamInput{Certificate: cert})
				return err
			},
			&model.Stream{},
		},
	}
	for name, kind := range kinds {
		t.Run(name, func(t *testing.T) {
			for _, id := range []uint{theirs, 999999} {
				if _, err := kind.create("no."+name+".attach.example.test", 21001, ref(id)); err == nil {
					t.Fatalf("created with certificate %d", id)
				}
			}
			id, err := kind.create(name+".attach.example.test", 21002, ref(own))
			if err != nil {
				t.Fatal(err)
			}
			if err := kind.update(id, ref(theirs)); err == nil {
				t.Fatal("certificate of someone else attached")
			}
			// An admin put it there: saving the host again must keep working
			if err := database.DB().Model(kind.model).Where("id = ?", id).Update(colCertificateID, theirs).Error; err != nil {
				t.Fatal(err)
			}
			if err := kind.update(id, ref(theirs)); err != nil {
				t.Fatal(err)
			}
			if err := kind.update(id, ref(0)); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestAttachAccessList(t *testing.T) {
	a := manager()
	theirs, own := attachList(t, admin()), attachList(t, a)
	input := func(domain string) ProxyInput {
		return ProxyInput{
			DomainNames: strs(domain), ForwardScheme: new(schemeHTTP), ForwardHost: new("127.0.0.1"), ForwardPort: new(8080),
		}
	}
	for _, in := range []ProxyInput{{AccessListID: &theirs}, {Locations: attachLocations(theirs)}} {
		full := input("no.list.attach.example.test")
		full.AccessListID, full.Locations = in.AccessListID, in.Locations
		if _, err := CreateProxyHost(a, full); err == nil {
			t.Fatal("created with an access list of someone else")
		}
	}
	full := input("list.attach.example.test")
	full.AccessListID, full.Locations = &own, attachLocations(own)
	host, err := CreateProxyHost(a, full)
	if err != nil {
		t.Fatal(err)
	}
	for _, in := range []ProxyInput{{AccessListID: &theirs}, {Locations: attachLocations(theirs)}} {
		if _, err := UpdateProxyHost(a, host.ID, in); err == nil {
			t.Fatal("access list of someone else attached")
		}
	}

	// What an admin put on a location may stay there, but not move to the host
	if _, err := UpdateProxyHost(admin(), host.ID, ProxyInput{Locations: attachLocations(theirs)}); err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateProxyHost(a, host.ID, ProxyInput{Locations: attachLocations(theirs)}); err != nil {
		t.Fatal(err)
	}
	if _, err := UpdateProxyHost(a, host.ID, ProxyInput{AccessListID: &theirs}); err == nil {
		t.Fatal("access list moved from a location to the host")
	}

	// Without access to the section not even own lists can be attached
	hidden := manager()
	hidden.Permissions.AccessLists = "hidden"
	full = input("hidden.attach.example.test")
	full.AccessListID = &own
	if _, err := CreateProxyHost(hidden, full); err == nil {
		t.Fatal("attached with access lists hidden")
	}
}
